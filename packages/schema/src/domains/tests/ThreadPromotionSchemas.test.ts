// SPDX-License-Identifier: AGPL-3.0-or-later

import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {ChannelTypes, MessageTypes} from '@fluxer/constants/src/ChannelConstants';
import {ChannelResponse} from '@fluxer/schema/src/domains/channel/ChannelSchemas';
import {ThreadPromotionSource} from '@fluxer/schema/src/domains/channel/ThreadPromotionFields';
import {
	PromotedTextChannelResponse,
	PromoteThreadRequest,
	PromoteThreadResponse,
	ThreadPromotedDispatch,
} from '@fluxer/schema/src/domains/channel/ThreadPromotionSchemas';
import {
	GuildAuditLogEntryResponse,
	GuildAuditLogListQueryWithThreads,
} from '@fluxer/schema/src/domains/guild/GuildAuditLogSchemas';
import {MessageResponseSchema} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {describe, expect, it} from 'vitest';

const idempotencyKey = '9d8746af-b853-42f6-914b-ecff24602392';
const promotedAt = '2026-01-01T00:00:00Z';
const info = {promotion_id: '100', starter_message_id: null, promoted_at: promotedAt};
const source = {
	parent_id: '200',
	parent_message_id: null,
	thread_type: ChannelTypes.PUBLIC_THREAD,
	parent_name: null,
	lineage: [{channel_id: '300', name: 'engineering'}],
};
const channel = {
	id: '400',
	guild_id: '500',
	parent_id: null,
	type: ChannelTypes.GUILD_TEXT,
	thread_promotion: info,
};
const response = {status: 'promoted', channel_id: channel.id, channel};
const dispatch = {guild_id: channel.guild_id, channel_id: channel.id, promotion_id: info.promotion_id};

describe('PromoteThreadRequest', () => {
	it('accepts omitted, null, and explicit destination categories', () => {
		expect(PromoteThreadRequest.parse({idempotency_key: idempotencyKey})).toEqual({idempotency_key: idempotencyKey});
		expect(PromoteThreadRequest.parse({idempotency_key: idempotencyKey, category_id: null})).toEqual({
			idempotency_key: idempotencyKey,
			category_id: null,
		});
		expect(
			PromoteThreadRequest.parse({idempotency_key: idempotencyKey, category_id: '300', name: 'Team Chat'}),
		).toEqual({
			idempotency_key: idempotencyKey,
			category_id: '300',
			name: 'Team Chat',
		});
	});

	it.each([
		['an invalid UUID', {idempotency_key: 'invalid'}],
		['an invalid category ID', {category_id: 300}],
		['a blank channel name', {name: '  '}],
		['an unknown field', {parent_id: '300'}],
	])('rejects %s', (_name, fields) => {
		expect(PromoteThreadRequest.safeParse({idempotency_key: idempotencyKey, ...fields}).success).toBe(false);
	});

	it('requires an idempotency key', () => {
		expect(PromoteThreadRequest.safeParse({}).success).toBe(false);
	});
});

describe('PromoteThreadResponse', () => {
	it('accepts a promoted text channel with optional source details', () => {
		expect(PromoteThreadResponse.parse(response)).toEqual(response);
		expect(PromoteThreadResponse.parse({...response, source})).toEqual({...response, source});
	});

	it.each([
		['a thread channel', {type: ChannelTypes.PUBLIC_THREAD}],
		['a missing guild ID', {guild_id: undefined}],
		['a missing category ID', {parent_id: undefined}],
		['missing promotion information', {thread_promotion: undefined}],
		['an invalid promotion timestamp', {thread_promotion: {...info, promoted_at: 'yesterday'}}],
		['extra promotion fields', {thread_promotion: {...info, parent_id: '200'}}],
	])('rejects %s', (_name, fields) => {
		expect(PromotedTextChannelResponse.safeParse({...channel, ...fields}).success).toBe(false);
	});

	it('rejects a non-promoted status and unknown response fields', () => {
		expect(PromoteThreadResponse.safeParse({...response, status: 'pending'}).success).toBe(false);
		expect(PromoteThreadResponse.safeParse({...response, source_parent_id: '200'}).success).toBe(false);
	});
});

describe('ThreadPromotionSource', () => {
	it.each([ChannelTypes.ANNOUNCEMENT_THREAD, ChannelTypes.PUBLIC_THREAD, ChannelTypes.PRIVATE_THREAD])(
		'accepts thread type %i with a redacted source message ID',
		(thread_type) => {
			const payload = {...source, thread_type};
			expect(ThreadPromotionSource.parse(payload)).toEqual(payload);
		},
	);

	it.each([
		['a non-thread type', {thread_type: ChannelTypes.GUILD_TEXT}],
		['a missing source message ID', {parent_message_id: undefined}],
		['gateway-only member IDs', {member_ids: ['600']}],
		['unknown lineage fields', {lineage: [{channel_id: '300', name: 'engineering', guild_id: '500'}]}],
	])('rejects %s', (_name, fields) => {
		expect(ThreadPromotionSource.safeParse({...source, ...fields}).success).toBe(false);
	});
});

describe('ThreadPromotedDispatch', () => {
	const upsert = {...dispatch, action: 'upsert', channel};
	const remove = {...dispatch, action: 'remove_thread_view'};

	it('accepts an upsert with or without source details', () => {
		expect(ThreadPromotedDispatch.parse(upsert)).toEqual(upsert);
		expect(ThreadPromotedDispatch.parse({...upsert, source})).toEqual({...upsert, source});
	});

	it('accepts a removal with only the IDs', () => {
		expect(ThreadPromotedDispatch.parse(remove)).toEqual(remove);
	});

	it('rejects missing upsert data, extra removal data, and unknown actions', () => {
		expect(ThreadPromotedDispatch.safeParse({...dispatch, action: 'upsert'}).success).toBe(false);
		expect(ThreadPromotedDispatch.safeParse({...remove, channel}).success).toBe(false);
		expect(ThreadPromotedDispatch.safeParse({...remove, source}).success).toBe(false);
		expect(ThreadPromotedDispatch.safeParse({...remove, action: 'delete'}).success).toBe(false);
	});
});

it('preserves promotion information and source details on channel responses', () => {
	const payload = {...channel, thread_promotion_source: source};
	expect(ChannelResponse.parse(payload)).toEqual(payload);
});

it('preserves an optional promoted-channel link on message responses and rejects extra link fields', () => {
	const message = {
		id: '600',
		channel_id: source.parent_id,
		author: {
			id: '700',
			username: 'alice',
			discriminator: '0001',
			global_name: null,
			avatar: null,
			avatar_color: null,
			flags: 0,
		},
		type: MessageTypes.DEFAULT,
		flags: 0,
		content: '',
		timestamp: promotedAt,
		pinned: false,
		mention_everyone: false,
		tts: false,
		mentions: [],
		mention_roles: [],
	};
	const link = {id: channel.id, guild_id: channel.guild_id};
	expect(MessageResponseSchema.parse(message)).toEqual(message);
	expect(MessageResponseSchema.parse({...message, promoted_channel: link}).promoted_channel).toEqual(link);
	expect(MessageResponseSchema.safeParse({...message, promoted_channel: {...link, name: 'team-chat'}}).success).toBe(
		false,
	);
});

it('accepts a thread promotion audit entry and filters it on thread-aware requests', () => {
	const entry = {
		id: '800',
		action_type: AuditLogActionType.THREAD_PROMOTE,
		target_id: channel.id,
		options: {
			promotion_id: info.promotion_id,
			source_parent_id: source.parent_id,
			source_message_id: '600',
		},
		changes: [
			{key: 'type', old_value: ChannelTypes.PUBLIC_THREAD, new_value: ChannelTypes.GUILD_TEXT},
			{key: 'parent_id', old_value: source.parent_id, new_value: null},
			{key: 'name', old_value: 'Discussion', new_value: 'team-chat'},
		],
	};

	expect(GuildAuditLogEntryResponse.parse(entry)).toEqual(entry);
	expect(GuildAuditLogListQueryWithThreads.parse({action_type: '113'})).toEqual({action_type: 113});
});
