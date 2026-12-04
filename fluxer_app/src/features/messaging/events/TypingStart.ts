// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import GuildMembers from '@app/features/member/state/GuildMembers';
import RollingTypingStore from '@app/features/typing/rolling/RollingTypingStore';
import {TypingIndicatorTextSchema} from '@fluxer/schema/src/domains/channel/TypingIndicatorSchemas';
import type {GuildMemberData} from '@fluxer/schema/src/domains/guild/GuildMemberSchemas';

interface TypingStartPayload {
	channel_id: string;
	user_id: string;
	timestamp: number;
	guild_id?: string;
	member?: GuildMemberData;
	custom_text?: string;
}

export function handleTypingStart(data: TypingStartPayload, _context: GatewayHandlerContext): void {
	if (data.guild_id && data.member) {
		GuildMembers.hydrateIfMissing(data.guild_id, data.member);
	}
	const customText = data.custom_text
		? TypingIndicatorTextSchema.safeParse(data.custom_text).data || undefined
		: undefined;
	RollingTypingStore.start(data.channel_id, data.user_id, 'gateway', customText);
}
