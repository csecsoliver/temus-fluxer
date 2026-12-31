// SPDX-License-Identifier: AGPL-3.0-or-later

import {randomUUID} from 'node:crypto';
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {ThreadPromotionRepository} from '@app/api/channel/repositories/ThreadPromotionRepository';
import {acceptInvite, createChannel, createChannelInvite, createGuild} from '@app/api/channel/tests/ChannelTestUtils';
import {threadsRequest} from '@app/api/channel/tests/ThreadTestUtils';
import {clearChannelThreadsTaintCacheForTesting} from '@app/api/experiment/ChannelThreadsGate';
import {addMemberRole, createRole} from '@app/api/guild/tests/GuildTestUtils';
import {ensureSessionStarted} from '@app/api/message/tests/MessageTestUtils';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {ChannelTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {ChannelResponse} from '@fluxer/schema/src/domains/channel/ChannelSchemas';
import type {PromoteThreadResponse} from '@fluxer/schema/src/domains/channel/ThreadPromotionSchemas';
import type {ThreadChannelResponse} from '@fluxer/schema/src/domains/channel/ThreadRequestSchemas';
import type {GuildAuditLogListResponse} from '@fluxer/schema/src/domains/guild/GuildAuditLogSchemas';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

describe('thread promotion routes', () => {
	let harness: ApiTestHarness;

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

	async function setup() {
		const owner = await createTestAccount(harness);
		const member = await createTestAccount(harness);
		const guild = await createGuild(harness, owner.token, 'promotion');
		const parent = await createChannel(harness, owner.token, guild.id, 'source');
		const invite = await createChannelInvite(harness, owner.token, parent.id);
		await acceptInvite(harness, member.token, invite.code);
		await ensureSessionStarted(harness, owner.token);
		await ensureSessionStarted(harness, member.token);
		return {owner, member, guild, parent};
	}

	function promote(token: string, id: string, body: Record<string, unknown>, capable = true) {
		return threadsRequest<PromoteThreadResponse>(harness, token, {capable}).post(`/channels/${id}/promote`).body(body);
	}

	function start(token: string, parentId: string, type: number, fields: Record<string, unknown> = {}) {
		return threadsRequest<ThreadChannelResponse>(harness, token)
			.post(`/channels/${parentId}/threads`)
			.body({name: 'Project Updates', type, ...fields})
			.expect(201)
			.execute();
	}

	it('promotes in place, places in the category, publishes the exact actor payload and records one audit entry', async () => {
		const {owner, guild, parent} = await setup();
		const category = await createChannel(harness, owner.token, guild.id, 'category', ChannelTypes.GUILD_CATEGORY);
		const thread = await start(owner.token, parent.id, ChannelTypes.PUBLIC_THREAD);
		const dispatch = vi.spyOn(getGatewayService(), 'promoteThread');
		const body = {idempotency_key: randomUUID(), category_id: category.id};
		const result = await promote(owner.token, thread.id, body)
			.header('X-Audit-Log-Reason', 'Project graduated')
			.expect(200)
			.execute();
		expect(result).toMatchObject({
			status: 'promoted',
			channel_id: thread.id,
			channel: {id: thread.id, type: ChannelTypes.GUILD_TEXT, name: 'project-updates', parent_id: category.id},
			source: {parent_id: parent.id, parent_message_id: null, thread_type: ChannelTypes.PUBLIC_THREAD},
		});
		expect(result.channel).not.toHaveProperty('thread_metadata');
		expect(result.channel).not.toHaveProperty('member');
		expect(
			(
				await promote(owner.token, thread.id, {...body, idempotency_key: body.idempotency_key.toUpperCase()})
					.expect(200)
					.execute()
			).channel.thread_promotion,
		).toEqual(result.channel.thread_promotion);
		expect(dispatch).toHaveBeenCalledTimes(1);
		const [payload] = dispatch.mock.calls[0]!;
		expect(payload).toEqual({
			guild_id: guild.id,
			channel_id: thread.id,
			promotion_id: result.channel.thread_promotion.promotion_id,
			channel: expect.objectContaining({id: thread.id, permission_overwrites: expect.any(Array)}),
			source: {
				parent_id: parent.id,
				parent_message_id: null,
				thread_type: ChannelTypes.PUBLIC_THREAD,
				parent_name: parent.name,
				thread_name: thread.name,
				promoter_id: owner.userId,
				member_ids: [owner.userId],
			},
			source_parent_update: null,
		});
		expect(payload.channel).not.toHaveProperty('thread_promotion_source');
		const audit = await threadsRequest<GuildAuditLogListResponse>(harness, owner.token)
			.get(`/guilds/${guild.id}/audit-logs?action_type=${AuditLogActionType.THREAD_PROMOTE}`)
			.expect(200)
			.execute();
		expect(audit.audit_log_entries).toEqual([
			expect.objectContaining({
				target_id: thread.id,
				reason: 'Project graduated',
				options: expect.objectContaining({
					promotion_id: result.channel.thread_promotion.promotion_id,
					source_parent_id: parent.id,
				}),
				changes: expect.arrayContaining([
					expect.objectContaining({
						key: 'type',
						old_value: ChannelTypes.PUBLIC_THREAD,
						new_value: ChannelTypes.GUILD_TEXT,
					}),
					expect.objectContaining({key: 'parent_id', old_value: parent.id, new_value: category.id}),
				]),
			}),
		]);
		await promote(owner.token, thread.id, {...body, name: 'different'})
			.expect(409, APIErrorCodes.THREAD_PROMOTION_CONFLICT)
			.execute();
	});

	it('enforces capability, authority, archived state, visible names and actor-bound replay', async () => {
		const {owner, member, guild, parent} = await setup();
		const thread = await start(owner.token, parent.id, ChannelTypes.PUBLIC_THREAD);
		const body = {idempotency_key: randomUUID()};
		await promote(owner.token, thread.id, body, false).expect(404).execute();
		await promote(member.token, thread.id, body).expect(403, APIErrorCodes.MISSING_PERMISSIONS).execute();
		await promote(owner.token, parent.id, body).expect(400, APIErrorCodes.INVALID_CHANNEL_TYPE).execute();
		await threadsRequest(harness, owner.token)
			.patch(`/channels/${thread.id}`)
			.body({archived: true})
			.expect(200)
			.execute();
		await promote(owner.token, thread.id, body).expect(403, APIErrorCodes.MISSING_PERMISSIONS).execute();
		await threadsRequest(harness, owner.token)
			.patch(`/channels/${thread.id}`)
			.body({archived: false})
			.expect(200)
			.execute();
		await createChannel(harness, owner.token, guild.id, 'project-updates', ChannelTypes.GUILD_VOICE);
		await createChannel(harness, owner.token, guild.id, 'project-updates');
		await promote(owner.token, thread.id, body).expect(409, APIErrorCodes.THREAD_PROMOTION_NAME_CONFLICT).execute();
		const named = {...body, name: 'new name'};
		await promote(owner.token, thread.id, named).expect(200).execute();
		await promote(member.token, thread.id, named).expect(409, APIErrorCodes.THREAD_PROMOTION_CONFLICT).execute();
		await threadsRequest(harness, owner.token)
			.patch(`/channels/${thread.id}`)
			.body({type: ChannelTypes.GUILD_ANNOUNCEMENT})
			.expect(200)
			.execute();
		await promote(owner.token, thread.id, named).expect(409, APIErrorCodes.THREAD_PROMOTION_CONFLICT).execute();
	});

	it('keeps private promotion hidden from nonmembers', async () => {
		const {owner, member, parent} = await setup();
		const thread = await start(owner.token, parent.id, ChannelTypes.PRIVATE_THREAD);
		const result = await promote(owner.token, thread.id, {idempotency_key: randomUUID()}).expect(200).execute();
		expect(result.channel.parent_id).toBeNull();
		await threadsRequest(harness, member.token).get(`/channels/${thread.id}`).expect(404).execute();
	});

	it.each([ChannelTypes.GUILD_ANNOUNCEMENT, ChannelTypes.GUILD_FORUM, ChannelTypes.GUILD_MEDIA])(
		'promotes a thread from parent type %s',
		async (type) => {
			const {owner, guild} = await setup();
			const parent = await threadsRequest<ChannelResponse>(harness, owner.token)
				.post(`/guilds/${guild.id}/channels`)
				.body({name: 'other-source', type})
				.expect(200)
				.execute();
			const forum = type !== ChannelTypes.GUILD_ANNOUNCEMENT;
			const threadType = forum ? ChannelTypes.PUBLIC_THREAD : ChannelTypes.ANNOUNCEMENT_THREAD;
			const thread = await start(owner.token, parent.id, threadType, forum ? {message: {content: 'original'}} : {});
			const result = await promote(owner.token, thread.id, {idempotency_key: randomUUID()}).expect(200).execute();
			expect(result.source?.thread_type).toBe(threadType);
			expect(result.channel.thread_promotion.starter_message_id).toBe(forum ? thread.id : null);
		},
	);

	describe('audit trail', () => {
		function auditLogs(token: string, guildId: string, query: string, capable = true) {
			return threadsRequest<GuildAuditLogListResponse>(harness, token, {capable})
				.get(`/guilds/${guildId}/audit-logs${query}`)
				.expect(200)
				.execute();
		}

		it('records the channel name even when promotion keeps the thread name, and keeps it across renames', async () => {
			const {owner, guild, parent} = await setup();
			const thread = await start(owner.token, parent.id, ChannelTypes.PUBLIC_THREAD, {name: 'project-updates'});
			await promote(owner.token, thread.id, {idempotency_key: randomUUID()}).expect(200).execute();
			await threadsRequest(harness, owner.token)
				.patch(`/channels/${thread.id}`)
				.body({name: 'renamed-later'})
				.expect(200)
				.execute();
			const audit = await auditLogs(owner.token, guild.id, `?action_type=${AuditLogActionType.THREAD_PROMOTE}`);
			expect(audit.audit_log_entries).toHaveLength(1);
			const changes = audit.audit_log_entries[0]!.changes ?? [];
			expect(changes).toContainEqual({key: 'name', new_value: 'project-updates'});
			expect(changes).toContainEqual(expect.objectContaining({key: 'type', new_value: ChannelTypes.GUILD_TEXT}));
		});

		it('shows legacy audit viewers a plain channel creation without thread-only source details', async () => {
			const {owner, guild, parent} = await setup();
			const thread = await start(owner.token, parent.id, ChannelTypes.PUBLIC_THREAD);
			await promote(owner.token, thread.id, {idempotency_key: randomUUID()})
				.header('X-Audit-Log-Reason', 'graduated')
				.expect(200)
				.execute();
			const legacy = await auditLogs(owner.token, guild.id, '', false);
			const created = legacy.audit_log_entries.find((entry) => entry.target_id === thread.id);
			expect(created).toMatchObject({
				action_type: AuditLogActionType.CHANNEL_CREATE,
				user_id: owner.userId,
				reason: 'graduated',
				options: {type: ChannelTypes.GUILD_TEXT},
				changes: expect.arrayContaining([
					{key: 'name', new_value: 'project-updates'},
					{key: 'type', new_value: ChannelTypes.GUILD_TEXT},
				]),
			});
			expect(JSON.stringify(created)).not.toContain(parent.id);
			expect(created?.options).not.toHaveProperty('promotion_id');
			expect(created?.options).not.toHaveProperty('source_parent_id');
			expect(legacy.audit_log_entries.some((entry) => entry.action_type === AuditLogActionType.THREAD_PROMOTE)).toBe(
				false,
			);
			const capable = await auditLogs(owner.token, guild.id, '');
			expect(capable.audit_log_entries.find((entry) => entry.target_id === thread.id)?.action_type).toBe(
				AuditLogActionType.THREAD_PROMOTE,
			);
		});

		it('keeps private-thread promotions out of legacy audit views', async () => {
			const {owner, guild, parent} = await setup();
			const thread = await start(owner.token, parent.id, ChannelTypes.PRIVATE_THREAD);
			await promote(owner.token, thread.id, {idempotency_key: randomUUID()}).expect(200).execute();
			const legacy = await auditLogs(owner.token, guild.id, '', false);
			expect(legacy.audit_log_entries.some((entry) => entry.target_id === thread.id)).toBe(false);
		});
	});

	describe('crash recovery', () => {
		function getChannel(token: string, id: string) {
			return threadsRequest<ChannelResponse>(harness, token).get(`/channels/${id}`);
		}

		it('keeps an interrupted promotion visible to guild admins and lets the original promoter finish it', async () => {
			const {owner, member, parent} = await setup();
			const thread = await start(owner.token, parent.id, ChannelTypes.PUBLIC_THREAD);
			const body = {idempotency_key: randomUUID()};
			// Simulate a crash after the channel CAS but before setPhase('published').
			vi.spyOn(ThreadPromotionRepository.prototype, 'setPhase').mockRejectedValueOnce(new Error('simulated crash'));
			await promote(owner.token, thread.id, body).expect(500).execute();

			// The channel is hidden from regular members but not from the admin/actor.
			await getChannel(member.token, thread.id).expect(404).execute();
			await getChannel(owner.token, thread.id).expect(200).execute();
			await promote(member.token, thread.id, {idempotency_key: randomUUID()}).expect(404).execute();

			// The original promoter resumes with the same idempotency key and completes cleanly.
			const recovered = await promote(owner.token, thread.id, body).expect(200).execute();
			expect(recovered.channel_id).toBe(thread.id);
			await getChannel(member.token, thread.id).expect(200).execute();
		});

		it('lets a guild admin with MANAGE_CHANNELS resume a stuck promotion with a fresh idempotency key', async () => {
			const {owner, member, guild, parent} = await setup();
			const admin = await createTestAccount(harness);
			const invite = await createChannelInvite(harness, owner.token, parent.id);
			await acceptInvite(harness, admin.token, invite.code);
			await ensureSessionStarted(harness, admin.token);
			const role = await createRole(harness, owner.token, guild.id, {
				name: 'promotion-rescuer',
				permissions: (Permissions.ADMINISTRATOR | Permissions.MANAGE_CHANNELS).toString(),
			});
			await addMemberRole(harness, owner.token, guild.id, admin.userId, role.id);

			const thread = await start(owner.token, parent.id, ChannelTypes.PUBLIC_THREAD);
			const body = {idempotency_key: randomUUID()};
			vi.spyOn(ThreadPromotionRepository.prototype, 'setPhase').mockRejectedValueOnce(new Error('simulated crash'));
			await promote(owner.token, thread.id, body).expect(500).execute();

			// A different guild admin (not the original promoter) can see and resume the channel.
			await getChannel(admin.token, thread.id).expect(200).execute();
			await getChannel(member.token, thread.id).expect(404).execute();
			const resumed = await promote(admin.token, thread.id, {idempotency_key: randomUUID()}).expect(200).execute();
			expect(resumed.channel_id).toBe(thread.id);
			await getChannel(member.token, thread.id).expect(200).execute();
		});

		it('emits exactly one THREAD_PROMOTE audit entry when replaying a crash between createLog and publish', async () => {
			const {owner, guild, parent} = await setup();
			const thread = await start(owner.token, parent.id, ChannelTypes.PUBLIC_THREAD);
			const body = {idempotency_key: randomUUID()};
			const dispatch = vi.spyOn(getGatewayService(), 'dispatchGuild');
			// Crash after the audit log row was written but before the phase flipped to published.
			vi.spyOn(ThreadPromotionRepository.prototype, 'setPhase').mockRejectedValueOnce(new Error('simulated crash'));
			await promote(owner.token, thread.id, body).expect(500).execute();
			expect(await promote(owner.token, thread.id, body).expect(200).execute()).toMatchObject({status: 'promoted'});

			const audit = await threadsRequest<GuildAuditLogListResponse>(harness, owner.token)
				.get(`/guilds/${guild.id}/audit-logs?action_type=${AuditLogActionType.THREAD_PROMOTE}`)
				.expect(200)
				.execute();
			expect(audit.audit_log_entries).toHaveLength(1);
			expect(audit.audit_log_entries[0]).toMatchObject({target_id: thread.id});
			const auditDispatches = dispatch.mock.calls.filter(([params]) => params.event === 'GUILD_AUDIT_LOG_ENTRY_CREATE');
			expect(auditDispatches).toHaveLength(1);
		});
	});
});
