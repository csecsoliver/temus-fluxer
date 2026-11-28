// SPDX-License-Identifier: AGPL-3.0-or-later

import {THREAD_CHANNEL_TYPES} from '@fluxer/constants/src/ThreadConstants';
import type {
	ThreadPromotionInfo,
	ThreadPromotionLineageEntry,
	ThreadPromotionSource,
} from '@fluxer/schema/src/domains/channel/ThreadPromotionFields';

/**
 * Pure helpers for thread-to-channel promotion. Nothing in this module may import a MobX store so the logic
 * stays unit-testable under plain Node; callers inject store lookups through the small structural interfaces below.
 */

export const PROMOTED_CHANNEL_NAME_MAX_LENGTH = 100;
export const PROMOTION_LINEAGE_MAX_DEPTH = 8;

export const PROMOTION_STRIPPED_THREAD_FIELDS = [
	'thread_metadata',
	'applied_tags',
	'message_count',
	'total_message_sent',
	'member_count',
	'member_ids_preview',
	'member',
	'newly_created',
] as const;

export interface PromotionChannelLike {
	readonly id: string;
	readonly guildId?: string;
	readonly name?: string;
	readonly type: number;
	readonly parentId: string | null;
	readonly threadPromotion: ThreadPromotionInfo | null;
	readonly threadPromotionSource: ThreadPromotionSource | null;
}

export type PromotionChannelLookup<T extends PromotionChannelLike = PromotionChannelLike> = (
	channelId: string,
) => T | undefined;

export interface PromotionStarterMessageLike {
	readonly id: string;
	readonly channelId: string;
	readonly guildId?: string | null;
	readonly promotedChannel?: {readonly id: string; readonly guildId: string} | null;
}

function isThreadType(type: number): boolean {
	return THREAD_CHANNEL_TYPES.has(type);
}

/**
 * Removes thread-only fields from a promoted channel wire/row. Promotions are replacements, not merges, so a stale
 * `thread_metadata` (archived/locked) or `member` must never survive on the resulting `GUILD_TEXT` channel.
 */
export function toPromotedChannelRow<T extends object>(channel: T): T {
	const next: Record<string, unknown> = {...(channel as Record<string, unknown>)};
	for (const key of PROMOTION_STRIPPED_THREAD_FIELDS) delete next[key];
	return next as unknown as T;
}

/**
 * Whether a record that left the thread index may be deleted from the channel store. A thread that was promoted
 * keeps its id but is no longer a thread, so reconnect/resume/list-sync cleanup must leave it alone.
 */
export function shouldRemoveChannelRecord(channel: {readonly type: number} | null | undefined): boolean {
	return channel == null || isThreadType(channel.type);
}

/**
 * Whether a cached record is known to no longer be a thread (e.g. it was promoted). Unknown records return `false`
 * so thread events for threads that simply are not cached yet keep their existing behaviour.
 */
export function isPromotedOrNonThread(channel: {readonly type: number} | null | undefined): boolean {
	return channel != null && !isThreadType(channel.type);
}

/**
 * Resolves the channel promoted from the thread a parent message started. Prefers the server-provided
 * `promoted_channel` link and falls back to the same-id channel record (promotion keeps the thread id).
 */
export function getPromotedChannelForStarter<T extends PromotionChannelLike>(
	message: PromotionStarterMessageLike,
	getChannel: PromotionChannelLookup<T>,
	canView: (channel: T) => boolean = () => true,
	guildChannels?: ReadonlyArray<T>,
): T | undefined {
	const candidateIds = message.promotedChannel?.id ? [message.promotedChannel.id, message.id] : [message.id];
	for (const candidateId of candidateIds) {
		const channel = getChannel(candidateId);
		if (!channel || isThreadType(channel.type) || channel.threadPromotion == null) continue;
		if (channel.id === message.channelId) continue;
		const linkedByServer = message.promotedChannel?.id === channel.id;
		const sourceParentId = channel.threadPromotionSource?.parent_id ?? null;
		const sourceMessageId = channel.threadPromotionSource?.parent_message_id ?? null;
		const starterMatches =
			channel.threadPromotion.starter_message_id === message.id ||
			sourceMessageId === message.id ||
			channel.id === message.id;
		const parentMatches = sourceParentId == null || sourceParentId === message.channelId;
		if (!linkedByServer && !(starterMatches && parentMatches)) continue;
		if (!canView(channel)) continue;
		return channel;
	}
	if (guildChannels) {
		for (const channel of guildChannels) {
			if (isThreadType(channel.type) || channel.threadPromotion == null) continue;
			if (channel.id === message.channelId) continue;
			const src = channel.threadPromotionSource;
			if (src?.parent_id === message.channelId && src.parent_message_id === message.id && canView(channel)) {
				return channel;
			}
		}
	}
	return undefined;
}

export interface PromotionLineageSegment {
	readonly channelId: string;
	readonly name: string | null;
	/** True when the channel is cached locally, i.e. the viewer can navigate to it. */
	readonly available: boolean;
}

/**
 * Builds the breadcrumb of channels this promoted channel descends from, oldest first, ending with the direct
 * parent. Walks the locally cached `threadPromotionSource` chain, falls back to the server-resolved `lineage`
 * for ancestors that are not cached, and guards against cycles and runaway depth.
 */
export function getPromotionLineage<T extends PromotionChannelLike>(
	channel: T,
	getChannel: PromotionChannelLookup<T>,
	maxDepth = PROMOTION_LINEAGE_MAX_DEPTH,
): ReadonlyArray<PromotionLineageSegment> {
	const source = channel.threadPromotionSource;
	if (source == null) return [];
	const seen = new Set<string>([channel.id]);
	const chain: Array<PromotionLineageSegment> = [];
	let currentId: string | null = source.parent_id;
	let currentName: string | null = source.parent_name ?? null;
	let fallbackLineage: ReadonlyArray<ThreadPromotionLineageEntry> = source.lineage ?? [];
	while (currentId != null && chain.length < maxDepth && !seen.has(currentId)) {
		seen.add(currentId);
		const cached = getChannel(currentId);
		chain.push({channelId: currentId, name: cached?.name ?? currentName, available: cached != null});
		const cachedSource = cached?.threadPromotion != null ? cached.threadPromotionSource : null;
		if (cachedSource != null) {
			currentId = cachedSource.parent_id;
			currentName = cachedSource.parent_name ?? null;
			if (cachedSource.lineage != null) fallbackLineage = cachedSource.lineage;
			continue;
		}
		break;
	}
	if (chain.length < maxDepth && fallbackLineage.length > 0) {
		const known = new Set(chain.map((segment) => segment.channelId));
		const ancestors: Array<PromotionLineageSegment> = [];
		for (let index = fallbackLineage.length - 1; index >= 0; index--) {
			const entry = fallbackLineage[index];
			if (seen.has(entry.channel_id) || known.has(entry.channel_id)) continue;
			if (chain.length + ancestors.length >= maxDepth) break;
			seen.add(entry.channel_id);
			const cached = getChannel(entry.channel_id);
			ancestors.push({channelId: entry.channel_id, name: cached?.name ?? entry.name, available: cached != null});
		}
		chain.push(...ancestors);
	}
	return chain.reverse();
}

/**
 * Suggests a channel name for a promoted thread: lowercased, whitespace collapsed to single hyphens, characters
 * that text channel names reject removed, trimmed to the channel name limit.
 */
export function suggestPromotedChannelName(threadName: string | null | undefined): string {
	const normalized = (threadName ?? '').normalize('NFKC').trim().toLowerCase();
	const slug = normalized
		.replace(/\s+/g, '-')
		.replace(/[!"#$%&'()*+,/:;<=>?@[\\\]^`{|}~]/g, '')
		.replace(/-{2,}/g, '-')
		.replace(/^-+|-+$/g, '');
	const truncated = Array.from(slug).slice(0, PROMOTED_CHANNEL_NAME_MAX_LENGTH).join('').replace(/-+$/g, '');
	return truncated.length > 0 ? truncated : 'promoted-thread';
}

export interface PromotionViewCapture {
	readonly threadId: string;
	/** The thread was open in the side panel next to `parentChannelId`. */
	readonly panelOpen: boolean;
	/** The thread was open as the main view (full view or mobile). */
	readonly fullView: boolean;
	readonly guildId: string | null;
	readonly parentChannelId: string | null;
	readonly anchorMessageId: string | null;
}

export interface PromotionRedirect {
	readonly guildId: string;
	readonly channelId: string;
	readonly messageId: string | null;
}

/**
 * Decides where the client should go after a thread it is viewing gets promoted. Only an open side panel needs
 * a route change: a full view keeps the same `/channels/:guild/:id` path and simply re-renders as a channel.
 */
export function resolvePromotionRedirect(
	capture: PromotionViewCapture,
	payload: {readonly channel_id: string; readonly guild_id: string},
): PromotionRedirect | null {
	if (capture.threadId !== payload.channel_id || !capture.panelOpen || capture.fullView) return null;
	const guildId = capture.guildId ?? payload.guild_id;
	return {guildId, channelId: payload.channel_id, messageId: capture.anchorMessageId};
}

export function promotionRedirectPath(redirect: PromotionRedirect): string {
	const base = `/channels/${redirect.guildId}/${redirect.channelId}`;
	return redirect.messageId ? `${base}/${redirect.messageId}` : base;
}
