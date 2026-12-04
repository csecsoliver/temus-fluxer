// SPDX-License-Identifier: AGPL-3.0-or-later

import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {
	createFriendship,
	createGuild,
	createPermissionOverwrite,
	setupTestGuildWithMembers,
} from '@app/api/channel/tests/ChannelTestUtils';
import {hostedAccountsDefaults, setCachedAccountsConfig} from '@app/api/instance/AccountsConfigCache';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {HTTP_STATUS} from '@app/api/test/TestConstants';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {blockUser} from '@app/api/user/tests/RelationshipTestUtils';
import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {TYPING_INDICATOR_TEXT_MAX_LENGTH} from '@fluxer/schema/src/domains/channel/TypingIndicatorSchemas';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

async function createDmChannel(
	harness: ApiTestHarness,
	token: string,
	recipientId: string,
): Promise<{
	id: string;
}> {
	return createBuilder<{
		id: string;
	}>(harness, token)
		.post('/users/@me/channels')
		.body({recipient_id: recipientId})
		.execute();
}

describe('Typing Indicators', () => {
	let harness: ApiTestHarness;
	beforeEach(async () => {
		harness = await createApiTestHarness();
	});
	afterEach(async () => {
		setCachedAccountsConfig(null);
		vi.restoreAllMocks();
		await harness?.shutdown();
	});
	test('preserves the default dispatch for no body, an empty body, and blank phrases', async () => {
		const user = await createTestAccount(harness);
		const guild = await createGuild(harness, user.token, 'Typing Test Guild');
		const channelId = guild.system_channel_id!;
		const dispatch = vi.spyOn(getGatewayService(), 'dispatchGuild');

		for (const body of [undefined, '', {}, {custom_text: ''}, {custom_text: '  '}]) {
			await createBuilder(harness, user.token)
				.post(`/channels/${channelId}/typing`)
				.body(body)
				.expect(HTTP_STATUS.NO_CONTENT)
				.execute();
		}

		expect(dispatch.mock.calls.map(([params]) => params)).toEqual(
			Array.from({length: 5}, () => ({
				guildId: BigInt(guild.id),
				event: 'TYPING_START',
				data: {channel_id: channelId, user_id: user.userId, timestamp: expect.any(Number)},
			})),
		);
	});

	test('dispatches the trimmed phrase with Unicode joiners and variation selectors intact', async () => {
		const user = await createTestAccount(harness);
		const guild = await createGuild(harness, user.token, 'Typing Test Guild');
		const channelId = guild.system_channel_id!;
		const dispatch = vi.spyOn(getGatewayService(), 'dispatchGuild');
		const phrase = 'כותב עכשיו 👩‍💻 ✍️';

		await createBuilder(harness, user.token)
			.post(`/channels/${channelId}/typing`)
			.body({custom_text: `  ${phrase}  `})
			.expect(HTTP_STATUS.NO_CONTENT)
			.execute();

		expect(dispatch).toHaveBeenCalledExactlyOnceWith({
			guildId: BigInt(guild.id),
			event: 'TYPING_START',
			data: {channel_id: channelId, user_id: user.userId, timestamp: expect.any(Number), custom_text: phrase},
		});
	});

	test.each([
		{
			restriction: 'an unclaimed account in legacy mode',
			route: 'unclaim',
			body: undefined,
			code: APIErrorCodes.UNCLAIMED_ACCOUNT_CANNOT_SEND_MESSAGES,
		},
		{
			restriction: 'a limited account',
			route: 'security-flags',
			body: {set_flags: ['ACCOUNT_LIMITED']},
			code: APIErrorCodes.ACCOUNT_LIMITED,
		},
	])('falls back to ordinary typing for $restriction', async ({route, body, code}) => {
		setCachedAccountsConfig({...hostedAccountsDefaults().accounts, interaction_tier: 'legacy'});
		const {
			members: [member],
			guild,
			systemChannel,
		} = await setupTestGuildWithMembers(harness, 1);
		await createBuilder(harness, '').post(`/test/users/${member.userId}/${route}`).body(body).execute();
		await createBuilder(harness, member.token)
			.post(`/channels/${systemChannel.id}/messages`)
			.body({content: 'hello'})
			.expect(HTTP_STATUS.FORBIDDEN, code)
			.execute();
		const dispatch = vi.spyOn(getGatewayService(), 'dispatchGuild');

		await createBuilder(harness, member.token)
			.post(`/channels/${systemChannel.id}/typing`)
			.body({custom_text: 'composing something'})
			.expect(HTTP_STATUS.NO_CONTENT)
			.execute();

		expect(dispatch).toHaveBeenCalledExactlyOnceWith({
			guildId: BigInt(guild.id),
			event: 'TYPING_START',
			data: {channel_id: systemChannel.id, user_id: member.userId, timestamp: expect.any(Number)},
		});
	});

	test('falls back to ordinary typing after a DM recipient blocks the sender', async () => {
		const sender = await createTestAccount(harness);
		const recipient = await createTestAccount(harness);
		await createFriendship(harness, sender, recipient);
		const channel = await createDmChannel(harness, sender.token, recipient.userId);
		const dispatch = vi.spyOn(getGatewayService(), 'dispatchPresence');
		const typeWithPhrase = () =>
			createBuilder(harness, sender.token)
				.post(`/channels/${channel.id}/typing`)
				.body({custom_text: 'composing something'})
				.expect(HTTP_STATUS.NO_CONTENT)
				.execute();
		const data = {channel_id: channel.id, user_id: sender.userId, timestamp: expect.any(Number)};

		await typeWithPhrase();
		expect(dispatch).toHaveBeenCalledWith({
			userId: BigInt(recipient.userId),
			event: 'TYPING_START',
			data: {...data, custom_text: 'composing something'},
		});

		await blockUser(harness, recipient.token, sender.userId);
		dispatch.mockClear();
		await typeWithPhrase();
		expect(dispatch).toHaveBeenCalledWith({userId: BigInt(recipient.userId), event: 'TYPING_START', data});
	});

	test('rejects invalid custom phrases before dispatch', async () => {
		const user = await createTestAccount(harness);
		const guild = await createGuild(harness, user.token, 'Typing Test Guild');
		const dispatch = vi.spyOn(getGatewayService(), 'dispatchGuild');

		for (const customText of [
			42,
			null,
			'a'.repeat(TYPING_INDICATOR_TEXT_MAX_LENGTH + 1),
			'typing\n',
			'typing\u2028next',
			'typing\0now',
			'typing\u009fnow',
			'typing\u202enow',
			'typing\ud800now',
		]) {
			await createBuilder(harness, user.token)
				.post(`/channels/${guild.system_channel_id}/typing`)
				.body({custom_text: customText})
				.expect(HTTP_STATUS.BAD_REQUEST, APIErrorCodes.INVALID_FORM_BODY)
				.execute();
		}

		expect(dispatch).not.toHaveBeenCalled();
	});

	test('should reject typing indicator from user not in DM channel', async () => {
		const user1 = await createTestAccount(harness);
		const user2 = await createTestAccount(harness);
		const user3 = await createTestAccount(harness);
		await createFriendship(harness, user1, user2);
		const dmChannel = await createDmChannel(harness, user1.token, user2.userId);
		await createBuilder(harness, user3.token)
			.post(`/channels/${dmChannel.id}/typing`)
			.body({})
			.expect(HTTP_STATUS.NOT_FOUND)
			.execute();
	});
	test('should reject typing indicator from non-member in guild channel', async () => {
		const account = await createTestAccount(harness);
		const nonMember = await createTestAccount(harness);
		const guild = await createGuild(harness, account.token, 'Typing Test Guild');
		const channelId = guild.system_channel_id!;
		await createBuilder(harness, nonMember.token)
			.post(`/channels/${channelId}/typing`)
			.body({})
			.expect(HTTP_STATUS.FORBIDDEN)
			.execute();
	});
	test('should require SEND_MESSAGES permission for typing indicator', async () => {
		const {owner, members, systemChannel} = await setupTestGuildWithMembers(harness, 1);
		const member = members[0];
		await createPermissionOverwrite(harness, owner.token, systemChannel.id, member.userId, {
			type: 1,
			allow: '0',
			deny: Permissions.SEND_MESSAGES.toString(),
		});
		await createBuilder(harness, member.token)
			.post(`/channels/${systemChannel.id}/typing`)
			.body({})
			.expect(HTTP_STATUS.FORBIDDEN)
			.execute();
	});
});
