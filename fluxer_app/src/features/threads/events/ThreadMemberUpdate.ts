// SPDX-License-Identifier: AGPL-3.0-or-later

import Channels from '@app/features/channel/state/Channels';
import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import GuildReadState from '@app/features/guild/state/GuildReadState';
import ChannelThreads from '@app/features/threads/state/ChannelThreads';
import ThreadGuilds from '@app/features/threads/state/ThreadGuilds';
import ThreadMemberships from '@app/features/threads/state/ThreadMemberships';
import {isPromotedOrNonThread} from '@app/features/threads/utils/ThreadPromotionUtils';
import type {ThreadMemberResponse} from '@fluxer/schema/src/domains/channel/ThreadSchemas';

type ThreadMemberUpdatePayload = ThreadMemberResponse & {guild_id: string};

export function handleThreadMemberUpdate(data: ThreadMemberUpdatePayload, _context: GatewayHandlerContext): void {
	if (!ThreadGuilds.isActive(data.guild_id) || !data.id || !ChannelThreads.isCurrentUser(data.user_id)) return;
	// A late member event for a thread that was promoted must not resurrect a thread membership on the channel.
	if (isPromotedOrNonThread(Channels.getChannel(data.id))) return;
	ThreadMemberships.set(data.id, data);
	GuildReadState.handleGenericUpdate(data.id);
}
