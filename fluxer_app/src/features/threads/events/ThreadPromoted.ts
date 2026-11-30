// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import type {Channel, ChannelWire} from '@app/features/channel/models/Channel';
import Channels from '@app/features/channel/state/Channels';
import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import GuildReadState from '@app/features/guild/state/GuildReadState';
import * as MessageCommands from '@app/features/messaging/commands/MessageCommands';
import Messages from '@app/features/messaging/state/MessagingMessages';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import Permission from '@app/features/permissions/state/Permission';
import ReadStates from '@app/features/read_state/state/ReadStates';
import QuickSwitcher from '@app/features/search/state/QuickSwitcher';
import ChannelThreads from '@app/features/threads/state/ChannelThreads';
import * as PromotionTransition from '@app/features/threads/state/PromotionTransition';
import {MessageTypes} from '@fluxer/constants/src/ChannelConstants';
import {MAX_MESSAGES_PER_CHANNEL} from '@fluxer/constants/src/LimitConstants';
import type {MessageId} from '@fluxer/schema/src/branded/WireIds';
import type {ThreadPromotionSource} from '@fluxer/schema/src/domains/channel/ThreadPromotionFields';
import type {ThreadPromotedDispatch} from '@fluxer/schema/src/domains/channel/ThreadPromotionSchemas';
import * as SnowflakeUtils from '@fluxer/snowflake/src/SnowflakeUtils';
import {runInAction} from 'mobx';

export type ThreadPromotedPayload = ThreadPromotedDispatch;

export interface ThreadPromotionInput {
	readonly guild_id: string;
	readonly channel_id: string;
	readonly promotion_id: string;
	readonly channel: ChannelWire;
	readonly source?: ThreadPromotionSource;
}

function newestId(a: string | null | undefined, b: string | null | undefined): string | null {
	if (a == null) return b ?? null;
	if (b == null) return a;
	return SnowflakeUtils.compare(a, b) >= 0 ? a : b;
}

function isAlreadyApplied(prior: Channel | undefined, data: ThreadPromotionInput): boolean {
	return (
		prior != null &&
		!prior.isThread() &&
		prior.threadPromotion?.promotion_id === data.promotion_id &&
		!ChannelThreads.hasThread(data.channel_id)
	);
}

/**
 * Applies a thread-to-channel promotion in place. Shared by the `THREAD_PROMOTED` gateway dispatch and the REST
 * response of `POST /channels/:id/promote`, so whichever arrives first does the work and the other is a no-op
 * (apart from attaching a `source` the first one lacked).
 *
 * Returns whether this call performed the transition. A caller that shows its own success message must skip it when
 * this returns `false`: the promotion was already applied by the other path, which notified on its own.
 *
 * Deliberately never calls `cleanupChannelLocalState`, `Drafts.deleteChannelDraft` or `Messages.handleCleanup`:
 * the timeline, draft, pins, slowmode and read cursor all stay keyed by the unchanged id.
 */
export function applyThreadPromotion(data: ThreadPromotionInput, {notify = true}: {notify?: boolean} = {}): boolean {
	const channelId = data.channel_id;
	const prior = Channels.getChannel(channelId);
	if (prior && isAlreadyApplied(prior, data)) {
		const needsSourceUpgrade =
			data.source != null &&
			(prior.threadPromotionSource == null ||
				(data.source.lineage != null && prior.threadPromotionSource.lineage == null));
		if (needsSourceUpgrade) {
			Channels.promoteThread(prior.toJSON(), data.source);
		}
		return false;
	}
	const view = PromotionTransition.capture(channelId);
	const threadName = (prior?.isThread() ? prior.name : null) ?? data.source?.thread_name ?? null;
	const previousParentId = (prior?.isThread() ? prior.parentId : null) ?? data.source?.parent_id ?? null;
	const wire: ChannelWire = {
		...data.channel,
		id: channelId,
		guild_id: data.channel.guild_id ?? data.guild_id,
		last_message_id: newestId(data.channel.last_message_id, prior?.lastMessageId),
	};
	let promoted: Channel | undefined;
	runInAction(() => {
		const {wasMember} = ChannelThreads.promote(channelId);
		promoted = Channels.promoteThread(wire, data.source);
		Permission.handleChannelUpdate(channelId);
		ReadStates.handleThreadPromoted(channelId, wire, {wasMember});
		GuildReadState.handleGenericUpdate(channelId);
		if (previousParentId && previousParentId !== channelId) {
			GuildReadState.handleGenericUpdate(previousParentId);
		}
	});
	PromotionTransition.apply(view, {channel_id: channelId, guild_id: data.guild_id}, {threadName, notify});
	refreshPromotedStarter(channelId, wire.thread_promotion?.starter_message_id ?? null);
	QuickSwitcher.recomputeIfOpen();
	return promoted != null;
}

/**
 * Replaces a cached synthetic `THREAD_STARTER_MESSAGE` (or fills a missing materialized starter on a freshly
 * created thread) without flashing a loading skeleton, so the promoted channel shows the real normal message #1
 * immediately instead of waiting for a reload.
 */
function refreshPromotedStarter(channelId: string, starterId: string | null): void {
	if (!starterId) return;
	const cachedMessages = Messages.getMessages(channelId);
	const cachedStarter = Messages.getMessage(channelId, starterId);
	const hasSyntheticStarter = cachedStarter?.type === MessageTypes.THREAD_STARTER_MESSAGE;
	const missingStarterAtStart = cachedMessages.ready && !cachedMessages.hasMoreBefore && cachedStarter == null;
	if (!hasSyntheticStarter && !missingStarterAtStart) return;
	const jump =
		hasSyntheticStarter && cachedMessages.hasMoreAfter ? {messageId: starterId as MessageId, flash: false} : undefined;
	void MessageCommands.fetchMessages(channelId, null, null, MAX_MESSAGES_PER_CHANNEL, jump, {staleRefetch: true});
}

/**
 * Removes a thread the viewer could see but can no longer access after its promotion. Nothing about the destination
 * channel is revealed: the view simply closes like a removed private thread.
 */
export function removePromotedThreadView(data: {
	readonly guild_id: string;
	readonly channel_id: string;
	readonly promotion_id: string;
}): void {
	const channelId = data.channel_id;
	const prior = Channels.getChannel(channelId);
	if (prior && !prior.isThread() && prior.threadPromotion?.promotion_id !== data.promotion_id) {
		return;
	}
	const view = PromotionTransition.capture(channelId);
	const parentId = prior?.isThread() ? prior.parentId : null;
	if (view.fullView && parentId) {
		RouterUtils.replaceWith(Routes.guildChannel(data.guild_id, parentId));
	}
	runInAction(() => {
		ChannelThreads.removePromotedThreadView(channelId);
		if (parentId) GuildReadState.handleGenericUpdate(parentId);
	});
	Messages.handleCleanup();
	PromotionTransition.closeRemovedThreadView(view);
	QuickSwitcher.recomputeIfOpen();
}

export function handleThreadPromoted(data: ThreadPromotedPayload, _context: GatewayHandlerContext): void {
	if (data.action === 'upsert') {
		applyThreadPromotion({
			guild_id: data.guild_id,
			channel_id: data.channel_id,
			promotion_id: data.promotion_id,
			channel: data.channel as ChannelWire,
			source: data.source,
		});
		return;
	}
	removePromotedThreadView(data);
}
