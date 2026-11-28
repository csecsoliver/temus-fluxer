// SPDX-License-Identifier: AGPL-3.0-or-later

import type {Channel} from '@app/features/channel/models/Channel';
import Channels from '@app/features/channel/state/Channels';
import Permission from '@app/features/permissions/state/Permission';
import {
	getPromotedChannelForStarter,
	getPromotionLineage,
	type PromotionLineageSegment,
	type PromotionStarterMessageLike,
} from '@app/features/threads/utils/ThreadPromotionUtils';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';

const lookupChannel = (channelId: string): Channel | undefined => Channels.getChannel(channelId);
const canViewChannel = (channel: Channel): boolean => Permission.can(Permissions.VIEW_CHANNEL, channel);

/** The visible channel a parent message's thread was promoted to, if any. Reactive when read inside an observer. */
export function findPromotedChannelForMessage(message: PromotionStarterMessageLike): Channel | undefined {
	const parent = Channels.getChannel(message.channelId);
	const guildChannels = parent?.guildId ? Channels.getGuildChannels(parent.guildId) : undefined;
	return getPromotedChannelForStarter(message, lookupChannel, canViewChannel, guildChannels);
}

/** A promoted channel by id, only when the viewer can see it. */
export function findVisiblePromotedChannel(channelId: string | null | undefined): Channel | undefined {
	if (!channelId) return undefined;
	const channel = Channels.getChannel(channelId);
	return channel?.isPromotedThread() && canViewChannel(channel) ? channel : undefined;
}

/** The lineage segments for a promoted channel, with availability reflecting what the viewer can open. */
export function getVisiblePromotionLineage(channel: Channel): ReadonlyArray<PromotionLineageSegment> {
	return getPromotionLineage(channel, (channelId) => {
		const candidate = Channels.getChannel(channelId);
		return candidate && canViewChannel(candidate) ? candidate : undefined;
	});
}
