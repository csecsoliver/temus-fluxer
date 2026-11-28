// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ChannelID, GuildID, UserID} from '@app/api/BrandedTypes';
import {fetchManyInChunks, fetchOne} from '@app/api/database/CassandraQueryExecution';
import type {ChannelRow} from '@app/api/database/types/ChannelTypes';
import {
	THREAD_CHANNEL_TYPES,
	THREAD_FEATURE_CHANNEL_TYPES,
	viewerActive,
	viewerFromCtx,
} from '@app/api/experiment/ChannelThreadsGate';
import type {ReadStateMarker} from '@app/api/read_state/ReadStateRepository';
import {Channels} from '@app/api/Tables';
import type {HonoEnv} from '@app/api/types/HonoEnv';
import {ReadStateFlags} from '@fluxer/constants/src/ThreadConstants';
import type {Context} from 'hono';

export interface ReadStateChannelHint {
	type: number;
	guildId: GuildID | null;
	promoted?: boolean;
}

const FETCH_CHANNEL_META_CQL = Channels.selectCql({
	columns: ['channel_id', 'guild_id', 'type', 'promotion_id'],
	where: [Channels.where.eq('channel_id'), Channels.where.eq('soft_deleted')],
	limit: 1,
});

const FETCH_CHANNEL_METAS = Channels.select({
	columns: ['channel_id', 'guild_id', 'type', 'promotion_id'],
	where: [Channels.where.in('channel_id', 'channel_ids'), Channels.where.eq('soft_deleted')],
});
type ChannelMetaRow = Pick<ChannelRow, 'channel_id' | 'guild_id' | 'type' | 'promotion_id'>;

const CHANNEL_META_CACHE_MAX_ENTRIES = 50_000;

const channelMetaCache = new Map<string, ReadStateChannelHint>();

function rememberChannelMeta(channelId: ChannelID, meta: ReadStateChannelHint): void {
	const key = channelId.toString();
	channelMetaCache.delete(key);
	channelMetaCache.set(key, meta);
	if (channelMetaCache.size > CHANNEL_META_CACHE_MAX_ENTRIES) {
		const oldest = channelMetaCache.keys().next().value;
		if (oldest !== undefined) channelMetaCache.delete(oldest);
	}
}

// Called when a channel flips to promoted so cached meta (including the promoted flag) never goes stale.
export function invalidateReadStateChannelMeta(channelId: ChannelID): void {
	channelMetaCache.delete(channelId.toString());
}

function mapMeta(row: ChannelMetaRow): ReadStateChannelHint {
	return {type: row.type, guildId: row.guild_id ?? null, promoted: row.promotion_id != null};
}

export async function loadChannelMeta(channelId: ChannelID): Promise<ReadStateChannelHint | null> {
	const key = channelId.toString();
	const cached = channelMetaCache.get(key);
	if (cached !== undefined) return cached;
	const row = await fetchOne<ChannelMetaRow>(FETCH_CHANNEL_META_CQL, {channel_id: channelId, soft_deleted: false});
	if (!row) return null;
	const meta = mapMeta(row);
	rememberChannelMeta(channelId, meta);
	return meta;
}

export async function loadChannelMetas(channelIds: Array<ChannelID>): Promise<Map<ChannelID, ReadStateChannelHint>> {
	const rows = await fetchManyInChunks<ChannelMetaRow, ChannelID>(
		FETCH_CHANNEL_METAS,
		[...new Set(channelIds)],
		(chunk) => ({channel_ids: chunk, soft_deleted: false}),
	);
	return new Map(rows.map((row) => [row.channel_id, mapMeta(row)]));
}

export function readStateCapable(ctx: Context<HonoEnv>): boolean {
	const viewer = viewerFromCtx(ctx);
	return viewer.kind === 'user' && viewer.capable;
}

function readStateMarkerFor(channel: ReadStateChannelHint): ReadStateMarker | null {
	if (channel.guildId === null || !THREAD_FEATURE_CHANNEL_TYPES.has(channel.type)) return null;
	const flags =
		ReadStateFlags.IS_GUILD_CHANNEL | (THREAD_CHANNEL_TYPES.has(channel.type) ? ReadStateFlags.IS_THREAD : 0);
	return {flags, guildId: channel.guildId};
}

export async function resolveReadStateMarker(params: {
	userId: UserID;
	channelId: ChannelID;
	capable: boolean;
	channel?: ReadStateChannelHint | null;
}): Promise<ReadStateMarker | null> {
	const {userId, channelId, capable} = params;
	const hint = params.channel;
	// Legacy (non-capable) clients only ever need the promoted flag: when no hint says the channel is
	// promoted there is nothing more to resolve, so skip the lookup entirely instead of hitting the DB.
	if (!capable && hint?.promoted !== true) return null;
	const channel =
		hint && !THREAD_CHANNEL_TYPES.has(hint.type) && hint.promoted !== undefined
			? hint
			: await loadChannelMeta(channelId);
	if (channel?.promoted) return {flags: ReadStateFlags.IS_GUILD_CHANNEL, guildId: null};
	if (!channel || !capable) return null;
	const marker = readStateMarkerFor(channel);
	if (!marker) return null;
	return marker.guildId !== null && viewerActive({kind: 'user', userId, bot: false, capable}, marker.guildId)
		? marker
		: null;
}

export function clearReadStateChannelMetaCacheForTesting(): void {
	channelMetaCache.clear();
}
