// SPDX-License-Identifier: AGPL-3.0-or-later
// Run: node --import tsx --test src/features/gateway/snapshot/SnapshotChannelReducer.test.ts (cwd fluxer_app)

import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';
import {SnapshotChannelReducer} from '@app/features/gateway/snapshot/SnapshotChannelReducer';
import type {SnapshotReadStateRow} from '@app/features/gateway/snapshot/SnapshotEntities';
import type {GuildReadyData} from '@app/features/gateway/types/GatewayGuildTypes';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import type {Channel as WireChannel} from '@fluxer/schema/src/domains/channel/ChannelSchemas';
import type {ThreadPromotedDispatch} from '@fluxer/schema/src/domains/channel/ThreadPromotionSchemas';

const GUILD_ID = '100000000000000001';
const CATEGORY_ID = '100000000000000002';
const PARENT_ID = '100000000000000003';
const THREAD_ID = '100000000000000010';
const PROMOTION_ID = '100000000000000099';
const SELF_ID = '100000000000000500';
const LAST_MESSAGE_ID = '100000000000000050';
const ACK_MESSAGE_ID = '100000000000000040';

type EmittedOp = {kind: string; entity: string; key: string; value?: unknown};

interface Harness {
	reducer: SnapshotChannelReducer;
	channels: Map<string, WireChannel>;
	readStates: Map<string, SnapshotReadStateRow>;
	ops: Array<EmittedOp>;
	emit: (op: unknown) => void;
}

function createHarness(): Harness {
	const channels = new Map<string, WireChannel>();
	const readStates = new Map<string, SnapshotReadStateRow>();
	const ops: Array<EmittedOp> = [];
	const reducer = new SnapshotChannelReducer(channels, readStates, {
		getSelfUserId: () => SELF_ID,
		retainUser: () => {},
	});
	return {reducer, channels, readStates, ops, emit: (op) => ops.push(op as EmittedOp)};
}

function parentRow(): WireChannel {
	return {
		id: PARENT_ID,
		guild_id: GUILD_ID,
		type: ChannelTypes.GUILD_TEXT,
		name: 'general',
		parent_id: CATEGORY_ID,
		last_message_id: THREAD_ID,
	} as WireChannel;
}

function threadRow(): WireChannel {
	return {
		id: THREAD_ID,
		guild_id: GUILD_ID,
		type: ChannelTypes.PUBLIC_THREAD,
		name: 'Release planning',
		parent_id: PARENT_ID,
		owner_id: SELF_ID,
		last_message_id: LAST_MESSAGE_ID,
		message_count: 12,
		member_count: 3,
		thread_metadata: {
			archived: false,
			auto_archive_duration: 1440,
			archive_timestamp: '2026-11-01T00:00:00.000Z',
			locked: true,
		},
		member: {id: THREAD_ID, user_id: SELF_ID, join_timestamp: '2026-11-01T00:00:00.000Z', flags: 0},
	} as unknown as WireChannel;
}

function seededReadState(): SnapshotReadStateRow {
	return {
		ackMessageId: ACK_MESSAGE_ID,
		ackPinTimestamp: 1234,
		mentionCount: 2,
		serverVersion: '7',
		readStateKnown: true,
		lastMessageId: LAST_MESSAGE_ID,
		guildId: GUILD_ID,
	};
}

function upsertDispatch(overrides: Partial<Record<string, unknown>> = {}): ThreadPromotedDispatch {
	return {
		action: 'upsert',
		guild_id: GUILD_ID,
		channel_id: THREAD_ID,
		promotion_id: PROMOTION_ID,
		channel: {
			id: THREAD_ID,
			guild_id: GUILD_ID,
			type: ChannelTypes.GUILD_TEXT,
			name: 'release-planning',
			parent_id: CATEGORY_ID,
			position: 4,
			last_message_id: LAST_MESSAGE_ID,
			permission_overwrites: [],
			thread_promotion: {
				promotion_id: PROMOTION_ID,
				starter_message_id: THREAD_ID,
				promoted_at: '2026-11-28T12:00:00.000Z',
			},
			...overrides,
		},
	} as unknown as ThreadPromotedDispatch;
}

describe('SnapshotChannelReducer thread promotion', () => {
	let h: Harness;

	beforeEach(() => {
		h = createHarness();
		h.channels.set(PARENT_ID, parentRow());
		h.channels.set(THREAD_ID, threadRow());
		h.readStates.set(THREAD_ID, seededReadState());
	});

	it('regression: applyThreadDelete still deletes the thread row and its read state', () => {
		h.reducer.applyThreadDelete(h.emit as never, {id: THREAD_ID, guild_id: GUILD_ID});
		assert.equal(h.channels.has(THREAD_ID), false);
		assert.equal(h.readStates.has(THREAD_ID), false);
		assert.deepEqual(
			h.ops.map((op) => `${op.kind}:${op.entity}`),
			['delete:channel', 'delete:read_state'],
		);
	});

	it('applyThreadPromote replaces the row and drops every thread-only field', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		const row = h.channels.get(THREAD_ID) as unknown as Record<string, unknown>;
		assert.equal(row.type, ChannelTypes.GUILD_TEXT);
		assert.equal(row.parent_id, CATEGORY_ID);
		assert.equal(row.name, 'release-planning');
		for (const key of ['thread_metadata', 'member', 'message_count', 'member_count', 'owner_id']) {
			assert.equal(key in row, false, `${key} must not survive promotion`);
		}
		assert.deepEqual((row.thread_promotion as {promotion_id: string}).promotion_id, PROMOTION_ID);
	});

	it('applyThreadPromote preserves the ack cursor, mention count and pin ack', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		const readState = h.readStates.get(THREAD_ID);
		assert.ok(readState);
		assert.equal(readState.ackMessageId, ACK_MESSAGE_ID);
		assert.equal(readState.mentionCount, 2);
		assert.equal(readState.ackPinTimestamp, 1234);
		assert.equal(readState.readStateKnown, true);
		assert.equal(readState.serverVersion, '7');
		assert.equal(readState.lastMessageId, LAST_MESSAGE_ID);
		assert.deepEqual(
			h.ops.map((op) => `${op.kind}:${op.entity}`),
			['upsert:channel', 'upsert:read_state'],
		);
		assert.equal(
			h.ops.some((op) => op.kind === 'delete'),
			false,
		);
	});

	it('applyThreadPromote never moves last_message_id backwards', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch({last_message_id: '100000000000000020'}));
		assert.equal(h.channels.get(THREAD_ID)?.last_message_id, LAST_MESSAGE_ID);
	});

	it('applyThreadPromote is idempotent', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		const first = structuredClone(h.channels.get(THREAD_ID));
		const firstReadState = structuredClone(h.readStates.get(THREAD_ID));
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		assert.deepEqual(h.channels.get(THREAD_ID), first);
		assert.deepEqual(h.readStates.get(THREAD_ID), firstReadState);
	});

	it('applyThreadPromote attaches source and keeps it across a later source-less upsert', () => {
		const source = {
			parent_id: PARENT_ID,
			parent_message_id: THREAD_ID,
			thread_type: ChannelTypes.PUBLIC_THREAD,
			parent_name: 'general',
			thread_name: 'Release planning',
		};
		h.reducer.applyThreadPromote(h.emit as never, {...upsertDispatch(), source} as ThreadPromotedDispatch);
		assert.deepEqual(h.channels.get(THREAD_ID)?.thread_promotion_source, source);
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		assert.deepEqual(h.channels.get(THREAD_ID)?.thread_promotion_source, source);
	});

	it('promotes even when the thread row was never cached', () => {
		h.channels.delete(THREAD_ID);
		h.readStates.delete(THREAD_ID);
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		assert.equal(h.channels.get(THREAD_ID)?.type, ChannelTypes.GUILD_TEXT);
		assert.equal(h.readStates.get(THREAD_ID)?.lastMessageId, LAST_MESSAGE_ID);
	});

	it('remove_thread_view deletes the thread row and its read state', () => {
		h.reducer.applyThreadPromote(h.emit as never, {
			action: 'remove_thread_view',
			guild_id: GUILD_ID,
			channel_id: THREAD_ID,
			promotion_id: PROMOTION_ID,
		});
		assert.equal(h.channels.has(THREAD_ID), false);
		assert.equal(h.readStates.has(THREAD_ID), false);
	});

	it('remove_thread_view with a mismatched promotion_id leaves the promoted row and read state alone', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		h.reducer.applyThreadPromote(h.emit as never, {
			action: 'remove_thread_view',
			guild_id: GUILD_ID,
			channel_id: THREAD_ID,
			promotion_id: '100000000000000098',
		});
		assert.equal(h.channels.get(THREAD_ID)?.type, ChannelTypes.GUILD_TEXT);
		assert.equal(h.readStates.has(THREAD_ID), true);
		assert.equal(h.readStates.get(THREAD_ID)?.ackMessageId, ACK_MESSAGE_ID);
	});

	it('remove_thread_view still deletes a promoted row for the matching promotion_id', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		h.reducer.applyThreadPromote(h.emit as never, {
			action: 'remove_thread_view',
			guild_id: GUILD_ID,
			channel_id: THREAD_ID,
			promotion_id: PROMOTION_ID,
		});
		assert.equal(h.channels.has(THREAD_ID), false);
		assert.equal(h.readStates.has(THREAD_ID), false);
	});

	it('applyThreadPromote falls back to the dispatch guild_id when the channel omits it', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch({guild_id: undefined}));
		const row = h.channels.get(THREAD_ID) as unknown as Record<string, unknown>;
		assert.equal(row.guild_id, GUILD_ID);
		assert.equal(row.type, ChannelTypes.GUILD_TEXT);
		assert.equal(h.readStates.get(THREAD_ID)?.guildId, GUILD_ID);
	});

	it('remove_thread_view leaves an unrelated non-thread channel alone', () => {
		h.reducer.applyThreadPromote(h.emit as never, {
			action: 'remove_thread_view',
			guild_id: GUILD_ID,
			channel_id: PARENT_ID,
			promotion_id: PROMOTION_ID,
		});
		assert.equal(h.channels.has(PARENT_ID), true);
	});

	it('a subsequent applyThreadListSync without the thread keeps the promoted row and read state', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		h.reducer.applyThreadListSync(h.emit as never, {guild_id: GUILD_ID, threads: [], members: []});
		assert.equal(h.channels.get(THREAD_ID)?.type, ChannelTypes.GUILD_TEXT);
		assert.equal(h.readStates.get(THREAD_ID)?.ackMessageId, ACK_MESSAGE_ID);
	});

	it('a subsequent applyGuildCreate listing the promoted id as a channel keeps it', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		const promoted = h.channels.get(THREAD_ID) as WireChannel;
		const guild = {
			id: GUILD_ID,
			channels: [parentRow(), promoted],
			threads: [],
		} as unknown as GuildReadyData;
		h.reducer.applyGuildCreate(h.emit as never, guild);
		assert.equal(h.channels.get(THREAD_ID)?.type, ChannelTypes.GUILD_TEXT);
		assert.equal(h.readStates.get(THREAD_ID)?.ackMessageId, ACK_MESSAGE_ID);
		assert.equal(h.readStates.get(THREAD_ID)?.mentionCount, 2);
	});

	it('a stale thread upsert cannot turn the promoted row back into a thread', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		h.reducer.applyThreadUpsert(h.emit as never, threadRow() as never);
		assert.equal(h.channels.get(THREAD_ID)?.type, ChannelTypes.GUILD_TEXT);
	});

	it('a late THREAD_DELETE does not delete the promoted row', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		h.reducer.applyThreadDelete(h.emit as never, {id: THREAD_ID, guild_id: GUILD_ID});
		assert.equal(h.channels.get(THREAD_ID)?.type, ChannelTypes.GUILD_TEXT);
		assert.equal(h.readStates.has(THREAD_ID), true);
	});

	it('late thread member events are ignored for the promoted row', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		h.reducer.applyThreadMemberUpdate(
			h.emit as never,
			{
				id: THREAD_ID,
				user_id: SELF_ID,
				join_timestamp: '2026-11-01T00:00:00.000Z',
				flags: 0,
				guild_id: GUILD_ID,
			} as never,
		);
		h.reducer.applyThreadMembersUpdate(h.emit as never, {
			id: THREAD_ID,
			guild_id: GUILD_ID,
			member_count: 1,
		});
		const row = h.channels.get(THREAD_ID) as unknown as Record<string, unknown>;
		assert.equal('member' in row, false);
		assert.equal('member_count' in row, false);
	});

	it('messages in the promoted channel bump last_message_id', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		const nextId = '100000000000000060';
		h.reducer.applyMessageCreate(
			h.emit as never,
			{
				id: nextId,
				channel_id: THREAD_ID,
				guild_id: GUILD_ID,
				author: {id: '100000000000000777'},
			} as never,
		);
		assert.equal(h.channels.get(THREAD_ID)?.last_message_id, nextId);
		assert.equal(h.readStates.get(THREAD_ID)?.ackMessageId, ACK_MESSAGE_ID);
	});

	it('deleting the old parent channel does not delete the promoted channel', () => {
		h.reducer.applyThreadPromote(h.emit as never, upsertDispatch());
		h.reducer.applyChannelDelete(h.emit as never, {id: PARENT_ID, type: ChannelTypes.GUILD_TEXT});
		assert.equal(h.channels.has(PARENT_ID), false);
		assert.equal(h.channels.get(THREAD_ID)?.type, ChannelTypes.GUILD_TEXT);
	});
});
