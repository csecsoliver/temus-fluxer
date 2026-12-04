// SPDX-License-Identifier: AGPL-3.0-or-later

import type {UserID} from '@app/api/BrandedTypes';
import {dispatchChannelEvent} from '@app/api/channel/services/ChannelGatewayDispatch';
import type {IGatewayService} from '@app/api/infrastructure/IGatewayService';
import type {Channel} from '@app/api/models/Channel';

export class MessageReadStateService {
	constructor(private gatewayService: IGatewayService) {}
	async startTyping({
		channel,
		userId,
		customText,
	}: {
		channel: Channel;
		userId: UserID;
		customText?: string;
	}): Promise<void> {
		await dispatchChannelEvent({
			gatewayService: this.gatewayService,
			channel,
			event: 'TYPING_START',
			data: {
				channel_id: channel.id.toString(),
				user_id: userId.toString(),
				timestamp: Math.floor(Date.now() / 1000),
				...(customText ? {custom_text: customText} : {}),
			},
		});
	}
}
