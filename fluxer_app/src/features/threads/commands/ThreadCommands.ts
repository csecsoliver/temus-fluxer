// SPDX-License-Identifier: AGPL-3.0-or-later

import {Endpoints} from '@app/features/app/constants/Endpoints';
import type {Channel, ChannelWire} from '@app/features/channel/models/Channel';
import Channels from '@app/features/channel/state/Channels';
import {http} from '@app/features/platform/transport/RestTransport';
import {HttpError} from '@app/features/platform/types/EndpointError';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {applyThreadPromotion} from '@app/features/threads/events/ThreadPromoted';
import ChannelThreads from '@app/features/threads/state/ChannelThreads';
import ThreadGuilds from '@app/features/threads/state/ThreadGuilds';
import ThreadMemberships from '@app/features/threads/state/ThreadMemberships';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {THREAD_CHANNEL_TYPES, THREAD_SEARCH_MAX_LIMIT} from '@fluxer/constants/src/ThreadConstants';
import type {PromoteThreadResponse} from '@fluxer/schema/src/domains/channel/ThreadPromotionSchemas';
import type {ThreadMemberResponse} from '@fluxer/schema/src/domains/channel/ThreadSchemas';

const logger = new Logger('Threads');

export type ArchivedThreadListKind = 'public' | 'private' | 'joined';

export interface ArchivedThreadPage {
	threadIds: ReadonlyArray<string>;
	hasMore: boolean;
}

interface ThreadListResponse {
	threads: Array<ChannelWire>;
	members: Array<ThreadMemberResponse>;
	has_more?: boolean;
}

export interface ThreadPatchBody {
	name?: string;
	archived?: boolean;
	locked?: boolean;
	auto_archive_duration?: number;
	rate_limit_per_user?: number;
	invitable?: boolean;
}

export interface ThreadMemberSettingsBody {
	flags?: number;
	muted?: boolean;
	mute_config?: {end_time: string | null; selected_time_window: number} | null;
}

function assertActive(guildId: string | null | undefined): asserts guildId is string {
	if (!ThreadGuilds.isActive(guildId)) {
		throw new Error('Threads are not available in this community');
	}
}

function ingestThread(wire: ChannelWire, guildId: string): Channel | undefined {
	return ChannelThreads.upsert(wire, guildId);
}

export async function createThreadFromMessage(
	parent: Channel,
	messageId: string,
	body: {name: string; auto_archive_duration?: number},
): Promise<Channel | undefined> {
	assertActive(parent.guildId);
	const response = await http.post<ChannelWire>(Endpoints.CHANNEL_MESSAGE_THREADS(parent.id, messageId), {
		body: {
			...body,
			auto_archive_duration: body.auto_archive_duration ?? parent.defaultAutoArchiveDuration ?? undefined,
		},
	});
	return ingestThread(response.body, parent.guildId);
}

export async function createThread(
	parent: Channel,
	body: {name: string; type: number; auto_archive_duration?: number; invitable?: boolean},
): Promise<Channel | undefined> {
	assertActive(parent.guildId);
	const withDuration = {
		...body,
		auto_archive_duration: body.auto_archive_duration ?? parent.defaultAutoArchiveDuration ?? undefined,
	};
	const payload = body.type === ChannelTypes.PRIVATE_THREAD ? withDuration : {...withDuration, invitable: undefined};
	const response = await http.post<ChannelWire>(Endpoints.CHANNEL_THREADS(parent.id), {body: payload});
	return ingestThread(response.body, parent.guildId);
}

export interface PromoteThreadBody {
	idempotency_key: string;
	name?: string;
	category_id?: string | null;
}

export interface PromoteThreadResult {
	readonly channel: Channel | undefined;
	/**
	 * False when the `THREAD_PROMOTED` dispatch applied the promotion (and toasted) before the REST reply landed, so the
	 * caller must not announce it a second time.
	 */
	readonly applied: boolean;
}

/**
 * Promotes a thread to a regular text channel with the same id. The response goes through the same in-place
 * transition as the `THREAD_PROMOTED` dispatch, so it does not matter which of the two arrives first.
 */
export async function promoteThread(thread: Channel, body: PromoteThreadBody): Promise<PromoteThreadResult> {
	const guildId = thread.guildId;
	if (!guildId) throw new Error('Cannot promote a thread outside a community');
	const response = await http.post<PromoteThreadResponse>(Endpoints.CHANNEL_THREAD_PROMOTE(thread.id), {body});
	const result = response.body;
	const applied = applyThreadPromotion(
		{
			guild_id: result.channel.guild_id ?? guildId,
			channel_id: result.channel_id,
			promotion_id: result.channel.thread_promotion.promotion_id,
			channel: result.channel as ChannelWire,
			source: result.source,
		},
		{notify: false},
	);
	return {channel: Channels.getChannel(result.channel_id), applied};
}

/** How long a promotion source that the server would not serve is left alone before another attempt. */
const PROMOTION_SOURCE_RETRY_MS = 30_000;

/**
 * Fetches the authenticated single-channel view of a promoted channel, which is the only read that carries
 * `thread_promotion_source` (after the server checked the viewer can see the original parent).
 *
 * Only in-flight requests are cached; both maps are evicted once the request settles so a transient failure or a
 * source the viewer may later gain access to is retried instead of being written off for the session.
 */
const promotionSourceRequests = new Map<string, Promise<void>>();
const promotionSourceRetryAt = new Map<string, number>();

export function fetchPromotionSource(channel: Channel): Promise<void> {
	const key = `${channel.id}:${channel.threadPromotion?.promotion_id ?? ''}`;
	const pending = promotionSourceRequests.get(key);
	if (pending) return pending;
	const retryAt = promotionSourceRetryAt.get(key);
	if (retryAt != null) {
		if (retryAt > Date.now()) return Promise.resolve();
		promotionSourceRetryAt.delete(key);
	}
	const request = (async () => {
		try {
			const response = await http.get<ChannelWire>(Endpoints.CHANNEL(channel.id));
			const wire = response.body;
			const current = Channels.getChannel(channel.id);
			if (
				!wire?.thread_promotion_source ||
				!current?.threadPromotion ||
				current.isThread() ||
				wire.thread_promotion?.promotion_id !== current.threadPromotion.promotion_id
			) {
				promotionSourceRetryAt.set(key, Date.now() + PROMOTION_SOURCE_RETRY_MS);
				return;
			}
			// The record now carries the source, so `needsSource` goes false and the banner stops asking.
			// If a lineage-upgrade fetch returned no lineage (e.g. grandparent hidden), cool down retries.
			const hadSource = current.threadPromotionSource != null;
			Channels.promoteThread(current.toJSON(), wire.thread_promotion_source);
			if (hadSource && wire.thread_promotion_source.lineage == null) {
				promotionSourceRetryAt.set(key, Date.now() + PROMOTION_SOURCE_RETRY_MS);
			} else {
				promotionSourceRetryAt.delete(key);
			}
		} catch (error) {
			logger.warn(`Failed to load promotion source for ${channel.id}`, error);
			promotionSourceRetryAt.set(key, Date.now() + PROMOTION_SOURCE_RETRY_MS);
		}
	})().finally(() => promotionSourceRequests.delete(key));
	promotionSourceRequests.set(key, request);
	return request;
}

async function fetchThread(guildId: string, threadId: string): Promise<Channel | undefined> {
	assertActive(guildId);
	const response = await http.get<ChannelWire>(Endpoints.CHANNEL(threadId));
	const wire = response.body;
	if (!wire || !THREAD_CHANNEL_TYPES.has(wire.type)) {
		return undefined;
	}
	return ingestThread(wire, guildId);
}

export async function updateThread(thread: Channel, body: ThreadPatchBody): Promise<void> {
	assertActive(thread.guildId);
	const response = await http.patch<ChannelWire>(Endpoints.CHANNEL(thread.id), {body});
	ingestThread(response.body, thread.guildId);
}

export async function deleteThread(thread: Channel): Promise<void> {
	assertActive(thread.guildId);
	await http.delete(Endpoints.CHANNEL(thread.id));
}

export async function joinThread(thread: Channel): Promise<void> {
	assertActive(thread.guildId);
	await http.put(Endpoints.CHANNEL_THREAD_MEMBER(thread.id));
}

export async function leaveThread(thread: Channel): Promise<void> {
	assertActive(thread.guildId);
	await http.delete(Endpoints.CHANNEL_THREAD_MEMBER(thread.id));
	ThreadMemberships.remove(thread.id);
}

export async function removeThreadMember(thread: Channel, userId: string): Promise<void> {
	assertActive(thread.guildId);
	await http.delete(Endpoints.CHANNEL_THREAD_MEMBER(thread.id, userId));
}

export async function updateThreadMemberSettings(thread: Channel, body: ThreadMemberSettingsBody): Promise<void> {
	assertActive(thread.guildId);
	const response = await http.patch<ThreadMemberResponse | undefined>(
		Endpoints.CHANNEL_THREAD_MEMBER_SETTINGS(thread.id),
		{body},
	);
	if (response.body) {
		ThreadMemberships.set(thread.id, response.body);
	}
}

export async function fetchArchivedThreads(
	parent: Channel,
	kind: ArchivedThreadListKind,
	before?: string,
): Promise<ArchivedThreadPage> {
	assertActive(parent.guildId);
	let endpoint: string;
	if (kind === 'public') {
		endpoint = Endpoints.CHANNEL_THREADS_ARCHIVED_PUBLIC(parent.id);
	} else if (kind === 'private') {
		endpoint = Endpoints.CHANNEL_THREADS_ARCHIVED_PRIVATE(parent.id);
	} else {
		endpoint = Endpoints.CHANNEL_THREADS_JOINED_ARCHIVED_PRIVATE(parent.id);
	}
	const response = await http.get<ThreadListResponse>(endpoint, {query: before ? {before} : {}});
	const body = response.body;
	const membersByThread = new Map<string, ThreadMemberResponse>();
	for (const member of body?.members ?? []) {
		if (member.id) membersByThread.set(member.id, member);
	}
	const threadIds: Array<string> = [];
	for (const thread of body?.threads ?? []) {
		const member = membersByThread.get(thread.id);
		if (ingestThread(member ? {...thread, member} : thread, parent.guildId)) {
			threadIds.push(thread.id);
		}
	}
	return {threadIds, hasMore: body?.has_more ?? false};
}

export async function ensureThreadLoaded(guildId: string, threadId: string): Promise<boolean> {
	if (Channels.getChannel(threadId)) return true;
	if (!ThreadGuilds.isActive(guildId)) return false;
	try {
		return (await fetchThread(guildId, threadId)) != null;
	} catch (error) {
		logger.warn(`Failed to load thread ${threadId}`, error);
		return false;
	}
}

const MAX_THREAD_LOOKUPS_PER_BATCH = 25;
const nonThreadChannelIds = new Set<string>();

export async function loadThreadsForMessages(
	messages: ReadonlyArray<{channel_id: string; guild_id?: string}>,
): Promise<void> {
	if (!ThreadGuilds.anyActive) return;
	const pending = new Set<string>();
	for (const message of messages) {
		if (pending.size >= MAX_THREAD_LOOKUPS_PER_BATCH) break;
		if (message.guild_id && !ThreadGuilds.isActive(message.guild_id)) continue;
		if (Channels.getChannel(message.channel_id)) continue;
		if (nonThreadChannelIds.has(message.channel_id)) continue;
		pending.add(message.channel_id);
	}
	await Promise.all(Array.from(pending, loadUnknownThreadOnce));
}

const unknownThreadLookups = new Map<string, Promise<void>>();

function loadUnknownThreadOnce(channelId: string): Promise<void> {
	const existing = unknownThreadLookups.get(channelId);
	if (existing) return existing;
	const lookup = loadUnknownThread(channelId).finally(() => unknownThreadLookups.delete(channelId));
	unknownThreadLookups.set(channelId, lookup);
	return lookup;
}

async function loadUnknownThread(channelId: string): Promise<void> {
	try {
		const response = await http.get<ChannelWire>(Endpoints.CHANNEL(channelId));
		const wire = response.body;
		if (!wire || !THREAD_CHANNEL_TYPES.has(wire.type) || !wire.guild_id) {
			nonThreadChannelIds.add(channelId);
			return;
		}
		if (!ThreadGuilds.isActive(wire.guild_id)) return;
		ingestThread(wire, wire.guild_id);
	} catch (error) {
		if (error instanceof HttpError && (error.status === 403 || error.status === 404)) {
			nonThreadChannelIds.add(channelId);
			return;
		}
		logger.warn(`Failed to load channel ${channelId}`, error);
	}
}

export function ingestSearchThreads(
	threads: ReadonlyArray<ChannelWire>,
	members: ReadonlyArray<ThreadMemberResponse>,
): void {
	const membersByThread = new Map<string, ThreadMemberResponse>();
	for (const member of members) {
		if (member.id) membersByThread.set(member.id, member);
	}
	for (const thread of threads) {
		if (!thread.guild_id || !ThreadGuilds.isActive(thread.guild_id)) continue;
		const member = membersByThread.get(thread.id);
		ingestThread(member ? {...thread, member} : thread, thread.guild_id);
	}
}

export type ThreadSearchResult =
	| {status: 'ok'; threadIds: ReadonlyArray<string>}
	| {status: 'indexing'; retryAfterSeconds: number | undefined};

export async function searchThreads(parent: Channel, name: string, archived: boolean): Promise<ThreadSearchResult> {
	const search = new URLSearchParams({
		name,
		archived: String(archived),
		sort_by: 'relevance',
		sort_order: 'desc',
		limit: String(THREAD_SEARCH_MAX_LIMIT),
	});
	const response = await http.get<
		{threads: Array<ChannelWire>; members: Array<ThreadMemberResponse>} | {retry_after?: number} | null
	>(`${Endpoints.CHANNEL_THREADS_SEARCH(parent.id)}?${search.toString()}`);
	if (response.status === 202) {
		return {status: 'indexing', retryAfterSeconds: (response.body as {retry_after?: number} | null)?.retry_after};
	}
	const body = response.body as {threads?: Array<ChannelWire>; members?: Array<ThreadMemberResponse>} | null;
	const threads = body?.threads ?? [];
	ingestSearchThreads(threads, body?.members ?? []);
	return {
		status: 'ok',
		threadIds: threads.filter((thread) => thread.parent_id === parent.id).map((thread) => thread.id),
	};
}
