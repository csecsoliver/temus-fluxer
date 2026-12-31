// SPDX-License-Identifier: AGPL-3.0-or-later

import {randomUUID} from 'node:crypto';
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createChannelID, createGuildID, createMessageID, createUserID} from '@app/api/BrandedTypes';
import {ChannelRepository} from '@app/api/channel/ChannelRepository';
import {ThreadPromotionRepository} from '@app/api/channel/repositories/ThreadPromotionRepository';
import {createChannel, createGuild} from '@app/api/channel/tests/ChannelTestUtils';
import {threadsRequest} from '@app/api/channel/tests/ThreadTestUtils';
import {upsertOne} from '@app/api/database/CassandraQueryExecution';
import {clearChannelThreadsTaintCacheForTesting} from '@app/api/experiment/ChannelThreadsGate';
import {ensureSessionStarted} from '@app/api/message/tests/MessageTestUtils';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getReadStateRepository, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {ReadStates, ThreadsByParent} from '@app/api/Tables';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {ChannelTypes, MessageTypes} from '@fluxer/constants/src/ChannelConstants';
import {ReadStateFlags, ThreadMemberFlags} from '@fluxer/constants/src/ThreadConstants';
import type {ChannelResponse} from '@fluxer/schema/src/domains/channel/ChannelSchemas';
import type {PromoteThreadResponse} from '@fluxer/schema/src/domains/channel/ThreadPromotionSchemas';
import type {ThreadChannelResponse} from '@fluxer/schema/src/domains/channel/ThreadRequestSchemas';
import type {MessageResponse} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

describe('thread promotion message path', () => {
	let harness: ApiTestHarness;
	const repository = new ChannelRepository();
	const links = new ThreadPromotionRepository();
	const channelId = (id: string) => createChannelID(BigInt(id));
	const messageId = (id: string) => createMessageID(BigInt(id));

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});
	beforeEach(async () => {
		await harness.reset();
		clearChannelThreadsTaintCacheForTesting();
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		clearChannelThreadsTaintCacheForTesting();
		await harness.shutdown();
	});

	function send(token: string, channel: string, content: string) {
		return threadsRequest<MessageResponse>(harness, token)
			.post(`/channels/${channel}/messages`)
			.body({content})
			.expect(200)
			.execute();
	}

	function start(token: string, sourceChannel: string, id: string, name: string) {
		return threadsRequest<ThreadChannelResponse>(harness, token)
			.post(`/channels/${sourceChannel}/messages/${id}/threads`)
			.body({name})
			.expect(201)
			.execute();
	}

	function promote(token: string, channel: string, key = randomUUID()) {
		return threadsRequest<PromoteThreadResponse>(harness, token)
			.post(`/channels/${channel}/promote`)
			.body({idempotency_key: key});
	}

	function get(token: string, channel: string, id: string) {
		return threadsRequest<MessageResponse>(harness, token)
			.get(`/channels/${channel}/messages/${id}`)
			.expect(200)
			.execute();
	}

	async function setup() {
		const owner = await createTestAccount(harness);
		const guild = await createGuild(harness, owner.token, 'promotion-path');
		const parent = await createChannel(harness, owner.token, guild.id, 'parent');
		await ensureSessionStarted(harness, owner.token);
		const source = await send(owner.token, parent.id, 'first message');
		const thread = await start(owner.token, parent.id, source.id, 'topic');
		return {owner, guild, parent, source, thread};
	}

	it('preserves history and read cursors, translates notifications, and links children across promotion lineage', async () => {
		const {owner, guild, parent, source, thread} = await setup();
		const reply = await send(owner.token, thread.id, 'reply');
		const userId = createUserID(BigInt(owner.userId));
		const guildId = createGuildID(BigInt(guild.id));
		const pinTime = new Date('2026-11-28T00:00:00Z');
		await upsertOne(
			ReadStates.upsertAll({
				user_id: userId,
				channel_id: channelId(thread.id),
				guild_id: guildId,
				message_id: messageId(reply.id),
				mention_count: 4,
				last_pin_timestamp: pinTime,
				flags: ReadStateFlags.IS_THREAD | ReadStateFlags.IS_GUILD_CHANNEL,
			}),
		);
		await threadsRequest(harness, owner.token)
			.patch(`/channels/${thread.id}/thread-members/@me/settings`)
			.body({flags: ThreadMemberFlags.NO_MESSAGES, muted: true})
			.expect(200)
			.execute();
		const sync = vi.spyOn(getGatewayService(), 'syncPushUserGuildSettings');
		const result = await promote(owner.token, thread.id).expect(200).execute();
		expect(result.channel.thread_promotion.starter_message_id).toBe(thread.id);
		expect((await getReadStateRepository().getReadState(userId, channelId(thread.id)))?.toRow()).toMatchObject({
			message_id: messageId(reply.id),
			mention_count: 4,
			last_pin_timestamp: pinTime,
			flags: ReadStateFlags.IS_GUILD_CHANNEL,
			guild_id: null,
		});
		expect(
			(await getUserRepository().findGuildSettings(userId, guildId))?.channelOverrides.get(channelId(thread.id)),
		).toMatchObject({messageNotifications: 2, muted: true});
		expect(sync).toHaveBeenCalled();
		const messages = await threadsRequest<Array<MessageResponse>>(harness, owner.token)
			.get(`/channels/${thread.id}/messages`)
			.expect(200)
			.execute();
		expect(messages.map(({id}) => id)).toEqual([reply.id, thread.id]);
		expect(messages[1]).toMatchObject({
			id: source.id,
			type: MessageTypes.DEFAULT,
			content: source.content,
			author: {id: owner.userId},
		});
		expect(await get(owner.token, parent.id, source.id)).toMatchObject({
			promoted_channel: {id: thread.id, guild_id: guild.id},
		});
		const child = await start(owner.token, thread.id, thread.id, 'child');
		expect(child.id).not.toBe(thread.id);
		expect(await links.getLinkedThread(channelId(thread.id), messageId(thread.id))).toBe(channelId(child.id));
		expect(await get(owner.token, child.id, child.id)).toMatchObject({
			message_reference: {channel_id: thread.id, message_id: thread.id},
			referenced_message: {id: thread.id, content: source.content},
		});
		const replyThread = await start(owner.token, thread.id, reply.id, 'reply-child');
		expect(await links.getLinkedThread(channelId(thread.id), messageId(reply.id))).toBe(channelId(replyThread.id));
		const recursive = await promote(owner.token, child.id).expect(200).execute();
		expect(recursive.source?.lineage).toEqual([
			{channel_id: parent.id, name: 'parent'},
			{channel_id: thread.id, name: 'topic'},
		]);
		const channel = await threadsRequest<ChannelResponse>(harness, owner.token)
			.get(`/channels/${child.id}`)
			.expect(200)
			.execute();
		expect(channel.thread_promotion_source).toEqual(recursive.source);
		await upsertOne(
			ThreadsByParent.upsertAll({
				parent_id: channelId(parent.id),
				thread_id: channelId(thread.id),
				guild_id: guildId,
				type: ChannelTypes.PUBLIC_THREAD,
			}),
		);
		const beforePurge = vi.fn();
		expect(
			await repository.threads.purgeThread(
				channelId(thread.id),
				{parentId: channelId(parent.id), guildId},
				beforePurge,
			),
		).toBe(false);
		expect(beforePurge).not.toHaveBeenCalled();
		await threadsRequest(harness, owner.token).delete(`/channels/${parent.id}`).expect(204).execute();
		expect((await get(owner.token, thread.id, reply.id)).content).toBe('reply');
	});

	it('copies a poll starter as text and leaves the poll and its votes with the original', async () => {
		const owner = await createTestAccount(harness);
		const guild = await createGuild(harness, owner.token, 'promotion-poll');
		const parent = await createChannel(harness, owner.token, guild.id, 'parent');
		await ensureSessionStarted(harness, owner.token);
		const source = await threadsRequest<MessageResponse>(harness, owner.token)
			.post(`/channels/${parent.id}/messages`)
			.body({
				poll: {
					question: {text: 'Lunch?'},
					answers: [{poll_media: {text: 'Soup', emoji: {name: '🍲'}}}, {poll_media: {text: 'Salad'}}],
					duration: 24,
				},
			})
			.expect(200)
			.execute();
		const thread = await start(owner.token, parent.id, source.id, 'topic');
		await promote(owner.token, thread.id).expect(200).execute();

		const copy = await get(owner.token, thread.id, thread.id);
		expect(copy.content).toBe('Lunch?\n- 🍲 Soup\n- Salad');
		expect(copy.poll ?? null).toBeNull();
		expect((await get(owner.token, parent.id, source.id)).poll?.question.text).toBe('Lunch?');
	});

	it('retries a failed acknowledged gateway publication without re-copying the starter or deleting history', async () => {
		const {owner, thread, source} = await setup();
		const gateway = vi.spyOn(getGatewayService(), 'promoteThread').mockRejectedValueOnce(new Error('timeout'));
		const key = randomUUID();
		await promote(owner.token, thread.id, key).expect(500).execute();
		const result = await promote(owner.token, thread.id, key).expect(200).execute();
		expect(result.channel_id).toBe(thread.id);
		expect(gateway).toHaveBeenCalledTimes(2);
		expect(gateway.mock.calls[0]?.[0]).toEqual(gateway.mock.calls[1]?.[0]);
		expect((await get(owner.token, thread.id, thread.id)).content).toBe(source.content);
	});
});
