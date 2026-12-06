// SPDX-License-Identifier: AGPL-3.0-or-later

import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {
	createChannel,
	createFriendship,
	createGuild,
	createPermissionOverwrite,
	sendChannelMessage,
	setupTestGuildWithMembers,
	updateChannel,
} from '@app/api/channel/tests/ChannelTestUtils';
import {threadsRequest} from '@app/api/channel/tests/ThreadTestUtils';
import {hostedAccountsDefaults, setCachedAccountsConfig} from '@app/api/instance/AccountsConfigCache';
import {ensureSessionStarted} from '@app/api/message/tests/MessageTestUtils';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getInstanceConfigRepository} from '@app/api/middleware/ServiceSingletons';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {HTTP_STATUS} from '@app/api/test/TestConstants';
import {createBuilder, createBuilderWithoutAuth} from '@app/api/test/TestRequestBuilder';
import {blockUser} from '@app/api/user/tests/RelationshipTestUtils';
import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {
	DEFAULT_TYPING_INDICATOR_PRESETS,
	TYPING_INDICATOR_TEXT_MAX_LENGTH,
	TYPING_INDICATOR_TEXT_RAW_MAX_LENGTH,
} from '@fluxer/schema/src/domains/channel/TypingIndicatorSchemas';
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

	test('dispatches a premade preset by default and drops arbitrary custom text when allow_custom_text is off', async () => {
		const user = await createTestAccount(harness);
		const guild = await createGuild(harness, user.token, 'Typing Test Guild');
		const channelId = guild.system_channel_id!;
		const dispatch = vi.spyOn(getGatewayService(), 'dispatchGuild');
		const preset = DEFAULT_TYPING_INDICATOR_PRESETS[0];

		await createBuilder(harness, user.token)
			.post(`/channels/${channelId}/typing`)
			.body({custom_text: `  ${preset}  `})
			.expect(HTTP_STATUS.NO_CONTENT)
			.execute();

		await createBuilder(harness, user.token)
			.post(`/channels/${channelId}/typing`)
			.body({custom_text: 'not in the preset list'})
			.expect(HTTP_STATUS.NO_CONTENT)
			.execute();

		expect(dispatch.mock.calls.map(([params]) => params)).toEqual([
			{
				guildId: BigInt(guild.id),
				event: 'TYPING_START',
				data: {channel_id: channelId, user_id: user.userId, timestamp: expect.any(Number), custom_text: preset},
			},
			{
				guildId: BigInt(guild.id),
				event: 'TYPING_START',
				data: {channel_id: channelId, user_id: user.userId, timestamp: expect.any(Number)},
			},
		]);
	});

	test('dispatches trimmed arbitrary phrases with Unicode joiners and variation selectors when allow_custom_text is enabled', async () => {
		await getInstanceConfigRepository().setTypingIndicatorsConfig({
			presets: [...DEFAULT_TYPING_INDICATOR_PRESETS],
			allow_custom_text: true,
		});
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
	])(
		'falls back to ordinary typing for $restriction when allow_custom_text is enabled',
		async ({route, body, code}) => {
			await getInstanceConfigRepository().setTypingIndicatorsConfig({
				presets: [...DEFAULT_TYPING_INDICATOR_PRESETS],
				allow_custom_text: true,
			});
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
		},
	);

	test('falls back to ordinary typing after a DM recipient blocks the sender when allow_custom_text is enabled', async () => {
		await getInstanceConfigRepository().setTypingIndicatorsConfig({
			presets: [...DEFAULT_TYPING_INDICATOR_PRESETS],
			allow_custom_text: true,
		});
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

	test('suppresses arbitrary custom text during an active slowmode cooldown but still allows a premade preset', async () => {
		await getInstanceConfigRepository().setTypingIndicatorsConfig({
			presets: [...DEFAULT_TYPING_INDICATOR_PRESETS],
			allow_custom_text: true,
		});
		const {owner, members, guild} = await setupTestGuildWithMembers(harness, 1);
		const member = members[0]!;
		await ensureSessionStarted(harness, member.token);
		const channel = await createChannel(harness, owner.token, guild.id, 'slowmode-typing');
		await updateChannel(harness, owner.token, channel.id, {rate_limit_per_user: 30});
		const preset = DEFAULT_TYPING_INDICATOR_PRESETS[0];
		const dispatch = vi.spyOn(getGatewayService(), 'dispatchGuild');
		const typing = (customText: string) =>
			threadsRequest(harness, member.token)
				.post(`/channels/${channel.id}/typing`)
				.body({custom_text: customText})
				.expect(HTTP_STATUS.NO_CONTENT)
				.execute();
		const typingStarts = () =>
			dispatch.mock.calls.map(([params]) => params).filter((params) => params.event === 'TYPING_START');

		await typing('composing something');
		expect(typingStarts().at(-1)?.data).toMatchObject({
			channel_id: channel.id,
			user_id: member.userId,
			custom_text: 'composing something',
		});

		await sendChannelMessage(harness, member.token, channel.id, 'start the slowmode cooldown');
		dispatch.mockClear();

		const {json: cooldown} = await threadsRequest<{message_send_cooldown_ms: number}>(harness, member.token)
			.post(`/channels/${channel.id}/typing`)
			.body({custom_text: 'composing something'})
			.expect(HTTP_STATUS.OK)
			.executeWithResponse();
		expect(cooldown.message_send_cooldown_ms).toBeGreaterThan(0);
		expect(typingStarts()).toHaveLength(1);
		expect(typingStarts()[0]!.data).toEqual({
			channel_id: channel.id,
			user_id: member.userId,
			timestamp: expect.any(Number),
		});

		dispatch.mockClear();
		await threadsRequest(harness, member.token)
			.post(`/channels/${channel.id}/typing`)
			.body({custom_text: preset})
			.expect(HTTP_STATUS.OK)
			.execute();
		expect(typingStarts()).toHaveLength(1);
		expect(typingStarts()[0]!.data).toEqual({
			channel_id: channel.id,
			user_id: member.userId,
			timestamp: expect.any(Number),
			custom_text: preset,
		});
	});

	test('publishes typing_indicators presets and allow_custom_text on /.well-known/fluxer', async () => {
		const fetchTypingIndicators = async () => {
			const {response, json} = await createBuilderWithoutAuth<{
				typing_indicators: {presets: Array<string>; allow_custom_text: boolean};
			}>(harness)
				.get('/.well-known/fluxer')
				.executeRaw();
			expect(response.status).toBe(HTTP_STATUS.OK);
			return json.typing_indicators;
		};

		expect(await fetchTypingIndicators()).toEqual({
			presets: [...DEFAULT_TYPING_INDICATOR_PRESETS],
			allow_custom_text: false,
		});

		await getInstanceConfigRepository().setTypingIndicatorsConfig({
			presets: ['is stirring the pot...', 'is stargazing...'],
			allow_custom_text: true,
		});

		expect(await fetchTypingIndicators()).toEqual({
			presets: ['is stirring the pot...', 'is stargazing...'],
			allow_custom_text: true,
		});
	});

	test('rejects invalid custom phrases before dispatch', async () => {
		const user = await createTestAccount(harness);
		const guild = await createGuild(harness, user.token, 'Typing Test Guild');
		const dispatch = vi.spyOn(getGatewayService(), 'dispatchGuild');

		for (const customText of [
			42,
			null,
			'a'.repeat(TYPING_INDICATOR_TEXT_MAX_LENGTH + 1),
			' '.repeat(TYPING_INDICATOR_TEXT_RAW_MAX_LENGTH) + 'a',
			'typing\n',
			'typing\u2028next',
			'typing\0now',
			'typing\u009fnow',
			'typing\u202enow',
			'typing\ud800now',
			'\u200b',
			'\u2800',
			'\u3164',
			'\u200d',
			'a\u0301\u0301\u0301\u0301',
			'hi\u{E0041}',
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
