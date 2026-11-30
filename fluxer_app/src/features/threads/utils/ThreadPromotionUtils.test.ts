// SPDX-License-Identifier: AGPL-3.0-or-later
// Run: node --import tsx --test src/features/threads/utils/ThreadPromotionUtils.test.ts (cwd fluxer_app)

import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
	channelDeniesEveryoneView,
	extractPromotionNameSuggestions,
	getPromotedChannelForStarter,
	getPromotionLineage,
	isPromotedOrNonThread,
	PROMOTED_CHANNEL_NAME_MAX_LENGTH,
	type PromotionChannelLike,
	type PromotionViewCapture,
	type PromotionVisibilityChannelLike,
	promotionRedirectPath,
	resolvePromotionRedirect,
	resolvePromotionVisibility,
	shouldRemoveChannelRecord,
	suggestPromotedChannelName,
	toPromotedChannelRow,
} from '@app/features/threads/utils/ThreadPromotionUtils';
import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {ChannelTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {ThreadPromotionSource} from '@fluxer/schema/src/domains/channel/ThreadPromotionFields';

const GUILD_ID = '200000000000000001';
const PARENT_ID = '200000000000000002';
const GRANDPARENT_ID = '200000000000000003';
const ROOT_ID = '200000000000000004';
const PROMOTED_ID = '200000000000000010';
const OTHER_ID = '200000000000000011';

function promotion(id = '200000000000000099', starter: string | null = PROMOTED_ID) {
	return {promotion_id: id, starter_message_id: starter, promoted_at: '2026-11-28T12:00:00.000Z'};
}

function source(parentId: string, extra: Partial<ThreadPromotionSource> = {}): ThreadPromotionSource {
	return {
		parent_id: parentId,
		parent_message_id: null,
		thread_type: ChannelTypes.PUBLIC_THREAD as 11,
		...extra,
	};
}

function channel(overrides: Partial<PromotionChannelLike> & {id: string}): PromotionChannelLike {
	return {
		guildId: GUILD_ID,
		name: overrides.id,
		type: ChannelTypes.GUILD_TEXT,
		parentId: null,
		threadPromotion: null,
		threadPromotionSource: null,
		...overrides,
	};
}

function lookup(...channels: Array<PromotionChannelLike>) {
	const map = new Map(channels.map((entry) => [entry.id, entry]));
	return (channelId: string) => map.get(channelId);
}

describe('getPromotedChannelForStarter (parent portal chip lookup)', () => {
	const promoted = channel({
		id: PROMOTED_ID,
		name: 'ideas',
		threadPromotion: promotion(),
		threadPromotionSource: source(PARENT_ID, {parent_message_id: PROMOTED_ID}),
	});

	it('finds the same-id promoted channel for the starter in the parent', () => {
		const result = getPromotedChannelForStarter({id: PROMOTED_ID, channelId: PARENT_ID}, lookup(promoted));
		assert.equal(result?.id, PROMOTED_ID);
	});

	it('prefers the server-provided promoted_channel link', () => {
		const linked = channel({id: OTHER_ID, threadPromotion: promotion('1', null)});
		const result = getPromotedChannelForStarter(
			{id: PROMOTED_ID, channelId: PARENT_ID, promotedChannel: {id: OTHER_ID, guildId: GUILD_ID}},
			lookup(promoted, linked),
		);
		assert.equal(result?.id, OTHER_ID);
	});

	it('ignores messages inside the promoted channel itself, so new threads can start there', () => {
		assert.equal(getPromotedChannelForStarter({id: PROMOTED_ID, channelId: PROMOTED_ID}, lookup(promoted)), undefined);
	});

	it('ignores a promoted channel whose source parent is a different channel', () => {
		assert.equal(getPromotedChannelForStarter({id: PROMOTED_ID, channelId: OTHER_ID}, lookup(promoted)), undefined);
	});

	it('ignores records that are still threads or were never promoted', () => {
		const thread = channel({id: PROMOTED_ID, type: ChannelTypes.PUBLIC_THREAD, threadPromotion: promotion()});
		const plain = channel({id: PROMOTED_ID});
		assert.equal(getPromotedChannelForStarter({id: PROMOTED_ID, channelId: PARENT_ID}, lookup(thread)), undefined);
		assert.equal(getPromotedChannelForStarter({id: PROMOTED_ID, channelId: PARENT_ID}, lookup(plain)), undefined);
	});

	it('hides the portal when the viewer cannot see the promoted channel', () => {
		const result = getPromotedChannelForStarter({id: PROMOTED_ID, channelId: PARENT_ID}, lookup(promoted), {
			canView: () => false,
		});
		assert.equal(result, undefined);
	});

	it('works before the source has been fetched (same-id match only)', () => {
		const withoutSource = channel({id: PROMOTED_ID, threadPromotion: promotion()});
		const result = getPromotedChannelForStarter({id: PROMOTED_ID, channelId: PARENT_ID}, lookup(withoutSource));
		assert.equal(result?.id, PROMOTED_ID);
	});
});

describe('getPromotionLineage', () => {
	it('returns the direct parent for a single promotion', () => {
		const parent = channel({id: PARENT_ID, name: 'general'});
		const promoted = channel({id: PROMOTED_ID, threadPromotion: promotion(), threadPromotionSource: source(PARENT_ID)});
		assert.deepEqual(getPromotionLineage(promoted, lookup(parent, promoted)), [
			{channelId: PARENT_ID, name: 'general', available: true},
		]);
	});

	it('walks cached promoted ancestors oldest first', () => {
		const root = channel({id: ROOT_ID, name: 'root'});
		const grandparent = channel({
			id: GRANDPARENT_ID,
			name: 'grand',
			threadPromotion: promotion('1', GRANDPARENT_ID),
			threadPromotionSource: source(ROOT_ID),
		});
		const parent = channel({
			id: PARENT_ID,
			name: 'parent',
			threadPromotion: promotion('2', PARENT_ID),
			threadPromotionSource: source(GRANDPARENT_ID),
		});
		const promoted = channel({
			id: PROMOTED_ID,
			threadPromotion: promotion('3'),
			threadPromotionSource: source(PARENT_ID),
		});
		const result = getPromotionLineage(promoted, lookup(root, grandparent, parent, promoted));
		assert.deepEqual(
			result.map((segment) => segment.channelId),
			[ROOT_ID, GRANDPARENT_ID, PARENT_ID],
		);
		assert.ok(result.every((segment) => segment.available));
	});

	it('falls back to the server lineage for ancestors that are not cached', () => {
		const promoted = channel({
			id: PROMOTED_ID,
			threadPromotion: promotion(),
			threadPromotionSource: source(PARENT_ID, {
				parent_name: 'parent',
				lineage: [
					{channel_id: ROOT_ID, name: 'root'},
					{channel_id: GRANDPARENT_ID, name: 'grand'},
				],
			}),
		});
		const result = getPromotionLineage(promoted, lookup(promoted));
		assert.deepEqual(result, [
			{channelId: ROOT_ID, name: 'root', available: false},
			{channelId: GRANDPARENT_ID, name: 'grand', available: false},
			{channelId: PARENT_ID, name: 'parent', available: false},
		]);
	});

	it('guards against cycles', () => {
		const a = channel({id: PARENT_ID, threadPromotion: promotion('1'), threadPromotionSource: source(GRANDPARENT_ID)});
		const b = channel({id: GRANDPARENT_ID, threadPromotion: promotion('2'), threadPromotionSource: source(PARENT_ID)});
		const promoted = channel({
			id: PROMOTED_ID,
			threadPromotion: promotion('3'),
			threadPromotionSource: source(PARENT_ID),
		});
		const result = getPromotionLineage(promoted, lookup(a, b, promoted));
		assert.deepEqual(
			result.map((segment) => segment.channelId),
			[GRANDPARENT_ID, PARENT_ID],
		);
	});

	it('guards against self-reference', () => {
		const promoted = channel({
			id: PROMOTED_ID,
			threadPromotion: promotion(),
			threadPromotionSource: source(PROMOTED_ID),
		});
		assert.deepEqual(getPromotionLineage(promoted, lookup(promoted)), []);
	});

	it('caps the depth', () => {
		const chain: Array<PromotionChannelLike> = [];
		for (let i = 0; i < 20; i++) {
			const id = `30000000000000${String(i).padStart(4, '0')}`;
			const next = `30000000000000${String(i + 1).padStart(4, '0')}`;
			chain.push(channel({id, threadPromotion: promotion(String(i)), threadPromotionSource: source(next)}));
		}
		assert.equal(getPromotionLineage(chain[0], lookup(...chain), 5).length, 5);
	});

	it('returns nothing when the source is unknown', () => {
		const promoted = channel({id: PROMOTED_ID, threadPromotion: promotion()});
		assert.deepEqual(getPromotionLineage(promoted, lookup(promoted)), []);
	});
});

describe('suggestPromotedChannelName', () => {
	it('slugifies the thread name', () => {
		assert.equal(suggestPromotedChannelName('  Release Planning: Q4!  '), 'release-planning-q4');
	});

	it('collapses separators and trims hyphens', () => {
		assert.equal(suggestPromotedChannelName('--a   --  b--'), 'a-b');
	});

	it('keeps non-latin letters', () => {
		assert.equal(suggestPromotedChannelName('Café Ünïcode 日本'), 'café-ünïcode-日本');
	});

	it('falls back when nothing usable remains', () => {
		assert.equal(suggestPromotedChannelName('!!!'), 'promoted-thread');
		assert.equal(suggestPromotedChannelName(null), 'promoted-thread');
	});

	it('respects the channel name limit', () => {
		const result = suggestPromotedChannelName('x'.repeat(250));
		assert.equal(Array.from(result).length, PROMOTED_CHANNEL_NAME_MAX_LENGTH);
	});

	it('drops a separator left dangling by the truncation', () => {
		const result = suggestPromotedChannelName(`${'a'.repeat(PROMOTED_CHANNEL_NAME_MAX_LENGTH - 1)} b`);
		assert.equal(result, 'a'.repeat(PROMOTED_CHANNEL_NAME_MAX_LENGTH - 1));
	});

	it('falls back when the name is nothing but separators', () => {
		assert.equal(suggestPromotedChannelName(`${'-'.repeat(250)}`), 'promoted-thread');
		assert.equal(suggestPromotedChannelName('\t\n  \n'), 'promoted-thread');
	});
});

describe('extractPromotionNameSuggestions', () => {
	function httpError(body: unknown) {
		return {name: 'HttpError', status: 409, body};
	}

	it('returns the suggestions from a THREAD_PROMOTION_NAME_CONFLICT 409 body', () => {
		const error = httpError({
			code: APIErrorCodes.THREAD_PROMOTION_NAME_CONFLICT,
			message: 'THREAD_PROMOTION_NAME_CONFLICT',
			suggestions: ['ideas-2', 'ideas-3'],
		});
		assert.deepEqual(extractPromotionNameSuggestions(error), ['ideas-2', 'ideas-3']);
	});

	it('trims, drops non-strings and duplicates', () => {
		const error = httpError({
			code: APIErrorCodes.THREAD_PROMOTION_NAME_CONFLICT,
			message: 'conflict',
			suggestions: [' ideas-2 ', '', 42, null, 'ideas-2', 'ideas-3'],
		});
		assert.deepEqual(extractPromotionNameSuggestions(error), ['ideas-2', 'ideas-3']);
	});

	it('returns nothing for other codes, missing suggestions, or non-HTTP errors', () => {
		assert.deepEqual(
			extractPromotionNameSuggestions(httpError({code: 'INVALID_FORM_BODY', message: 'nope', suggestions: ['x']})),
			[],
		);
		assert.deepEqual(
			extractPromotionNameSuggestions(httpError({code: APIErrorCodes.THREAD_PROMOTION_NAME_CONFLICT})),
			[],
		);
		assert.deepEqual(
			extractPromotionNameSuggestions(
				httpError({code: APIErrorCodes.THREAD_PROMOTION_NAME_CONFLICT, suggestions: 'ideas-2'}),
			),
			[],
		);
		assert.deepEqual(extractPromotionNameSuggestions(httpError(undefined)), []);
		assert.deepEqual(extractPromotionNameSuggestions(httpError('conflict')), []);
		assert.deepEqual(extractPromotionNameSuggestions(new Error('boom')), []);
		assert.deepEqual(extractPromotionNameSuggestions(null), []);
	});
});

describe('resolvePromotionVisibility', () => {
	function guildChannel(
		overrides: Partial<PromotionVisibilityChannelLike> & {id: string},
	): PromotionVisibilityChannelLike {
		return {...channel(overrides), guildId: GUILD_ID, permissionOverwrites: overrides.permissionOverwrites ?? {}};
	}

	function withEveryoneDenyView(channelLike: PromotionVisibilityChannelLike): PromotionVisibilityChannelLike {
		return {
			...channelLike,
			permissionOverwrites: {[GUILD_ID]: {deny: Permissions.VIEW_CHANNEL}},
		};
	}

	it('locks private for a private thread even when the parent is public', () => {
		const parent = guildChannel({id: PARENT_ID});
		assert.equal(
			resolvePromotionVisibility({isPrivateThread: true, parent, parentCategory: undefined, targetCategory: undefined}),
			'locked-private',
		);
	});

	it('locks private when the parent or its category hides @everyone', () => {
		const parent = withEveryoneDenyView(guildChannel({id: PARENT_ID}));
		assert.equal(
			resolvePromotionVisibility({
				isPrivateThread: false,
				parent,
				parentCategory: undefined,
				targetCategory: undefined,
			}),
			'locked-private',
		);
		const category = withEveryoneDenyView(guildChannel({id: ROOT_ID}));
		assert.equal(
			resolvePromotionVisibility({
				isPrivateThread: false,
				parent: guildChannel({id: PARENT_ID, parentId: ROOT_ID}),
				parentCategory: category,
				targetCategory: undefined,
			}),
			'locked-private',
		);
	});

	it('follows a narrower target category instead of the parent', () => {
		const parent = guildChannel({id: PARENT_ID, parentId: ROOT_ID});
		const parentCategory = guildChannel({id: ROOT_ID});
		const targetCategory = withEveryoneDenyView(guildChannel({id: OTHER_ID}));
		assert.equal(
			resolvePromotionVisibility({isPrivateThread: false, parent, parentCategory, targetCategory}),
			'category-restricted',
		);
	});

	it('inherits the parent when no narrower category is selected', () => {
		const parent = guildChannel({id: PARENT_ID, parentId: ROOT_ID});
		assert.equal(
			resolvePromotionVisibility({
				isPrivateThread: false,
				parent,
				parentCategory: guildChannel({id: ROOT_ID}),
				targetCategory: undefined,
			}),
			'inherits-parent',
		);
		assert.equal(
			resolvePromotionVisibility({
				isPrivateThread: false,
				parent,
				parentCategory: guildChannel({id: ROOT_ID}),
				targetCategory: guildChannel({id: OTHER_ID}),
			}),
			'inherits-parent',
		);
	});

	it('channelDeniesEveryoneView only reacts to the @everyone deny flag', () => {
		assert.equal(channelDeniesEveryoneView(undefined), false);
		assert.equal(channelDeniesEveryoneView(guildChannel({id: PARENT_ID})), false);
		assert.equal(
			channelDeniesEveryoneView({...guildChannel({id: PARENT_ID}), permissionOverwrites: {[GUILD_ID]: {deny: 0n}}}),
			false,
		);
		assert.equal(
			channelDeniesEveryoneView({
				...guildChannel({id: PARENT_ID}),
				permissionOverwrites: {[GUILD_ID]: {deny: Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES}},
			}),
			true,
		);
		// An overwrite for another principal must not hide the channel.
		assert.equal(
			channelDeniesEveryoneView({
				...guildChannel({id: PARENT_ID}),
				permissionOverwrites: {['999999999999999999']: {deny: Permissions.VIEW_CHANNEL}},
			}),
			false,
		);
	});
});

describe('resolvePromotionRedirect', () => {
	const base: PromotionViewCapture = {
		threadId: PROMOTED_ID,
		panelOpen: true,
		fullView: false,
		guildId: GUILD_ID,
		parentChannelId: PARENT_ID,
		anchorMessageId: null,
	};
	const payload = {channel_id: PROMOTED_ID, guild_id: GUILD_ID};

	it('moves an open side panel to the promoted channel', () => {
		const redirect = resolvePromotionRedirect(base, payload);
		assert.deepEqual(redirect, {guildId: GUILD_ID, channelId: PROMOTED_ID, messageId: null});
		assert.equal(redirect && promotionRedirectPath(redirect), `/channels/${GUILD_ID}/${PROMOTED_ID}`);
	});

	it('keeps the scroll anchor as a message route', () => {
		const redirect = resolvePromotionRedirect({...base, anchorMessageId: '200000000000000555'}, payload);
		assert.equal(
			redirect && promotionRedirectPath(redirect),
			`/channels/${GUILD_ID}/${PROMOTED_ID}/200000000000000555`,
		);
	});

	it('does not navigate a full view (same URL re-renders as a channel)', () => {
		assert.equal(resolvePromotionRedirect({...base, panelOpen: false, fullView: true}, payload), null);
	});

	it('does not navigate when the thread is not open', () => {
		assert.equal(resolvePromotionRedirect({...base, panelOpen: false}, payload), null);
	});

	it('does not navigate for a different thread', () => {
		assert.equal(resolvePromotionRedirect({...base, threadId: OTHER_ID}, payload), null);
	});
});

describe('reconnect / stale-event guards', () => {
	it('shouldRemoveChannelRecord allows removing threads and unknown records only', () => {
		assert.equal(shouldRemoveChannelRecord(undefined), true);
		assert.equal(shouldRemoveChannelRecord({type: ChannelTypes.PUBLIC_THREAD}), true);
		assert.equal(shouldRemoveChannelRecord({type: ChannelTypes.PRIVATE_THREAD}), true);
		assert.equal(shouldRemoveChannelRecord({type: ChannelTypes.GUILD_TEXT}), false);
	});

	it('isPromotedOrNonThread only flags cached non-thread records', () => {
		assert.equal(isPromotedOrNonThread(undefined), false);
		assert.equal(isPromotedOrNonThread({type: ChannelTypes.PUBLIC_THREAD}), false);
		assert.equal(isPromotedOrNonThread({type: ChannelTypes.GUILD_TEXT}), true);
	});

	it('toPromotedChannelRow strips thread-only fields and keeps channel fields', () => {
		const row = toPromotedChannelRow({
			id: PROMOTED_ID,
			type: ChannelTypes.GUILD_TEXT,
			thread_metadata: {archived: true},
			member: {},
			message_count: 3,
			member_count: 2,
			total_message_sent: 5,
			applied_tags: [],
			newly_created: true,
			default_auto_archive_duration: 60,
			permission_overwrites: [],
		});
		assert.deepEqual(Object.keys(row).sort(), ['default_auto_archive_duration', 'id', 'permission_overwrites', 'type']);
	});

	const chainPromoted = () => ({
		id: OTHER_ID,
		guildId: GUILD_ID,
		name: 'nested-promotion',
		type: ChannelTypes.GUILD_TEXT,
		parentId: null,
		threadPromotion: {
			promotion_id: '1800000000000000999',
			starter_message_id: OTHER_ID,
			promoted_at: '2026-11-28T19:00:00.000Z',
		},
		threadPromotionSource: {
			parent_id: PROMOTED_ID,
			parent_message_id: PROMOTED_ID,
			thread_type: ChannelTypes.PUBLIC_THREAD,
		},
	});

	const chainLookup = (id: string) => (id === OTHER_ID ? chainPromoted() : undefined);
	const chainIndex = (parentId: string, messageId: string) =>
		parentId === PROMOTED_ID && messageId === PROMOTED_ID ? OTHER_ID : undefined;

	it('resolves chain-promoted starter whose promoted channel id differs from message id', () => {
		const found = getPromotedChannelForStarter(
			{id: PROMOTED_ID, channelId: PROMOTED_ID, promotedChannel: null},
			chainLookup,
			{findPromotedIdBySource: chainIndex},
		);
		assert.equal(found?.id, OTHER_ID);
	});

	it('source-message index is a single lookup and respects canView', () => {
		let indexCalls = 0;
		const countedIndex = (parentId: string, messageId: string) => {
			indexCalls++;
			return chainIndex(parentId, messageId);
		};
		const message = {id: PROMOTED_ID, channelId: PROMOTED_ID, promotedChannel: null};
		assert.equal(
			getPromotedChannelForStarter(message, chainLookup, {canView: () => false, findPromotedIdBySource: countedIndex}),
			undefined,
		);
		assert.equal(indexCalls, 1);
		assert.equal(
			getPromotedChannelForStarter(message, chainLookup, {findPromotedIdBySource: countedIndex})?.id,
			OTHER_ID,
		);
	});

	it('ignores a source-message index hit that points at a thread or a non-promoted record', () => {
		const threadRecord = channel({
			id: OTHER_ID,
			type: ChannelTypes.PUBLIC_THREAD,
			threadPromotion: promotion(),
			threadPromotionSource: source(PROMOTED_ID, {parent_message_id: PROMOTED_ID}),
		});
		const plainRecord = channel({id: OTHER_ID});
		const asIndex = () => OTHER_ID;
		const message = {id: PROMOTED_ID, channelId: PROMOTED_ID, promotedChannel: null};
		assert.equal(
			getPromotedChannelForStarter(message, lookup(threadRecord), {findPromotedIdBySource: asIndex}),
			undefined,
		);
		assert.equal(
			getPromotedChannelForStarter(message, lookup(plainRecord), {findPromotedIdBySource: asIndex}),
			undefined,
		);
	});
});
