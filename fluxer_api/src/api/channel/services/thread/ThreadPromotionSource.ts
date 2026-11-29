// SPDX-License-Identifier: AGPL-3.0-or-later

import type {UserID} from '@app/api/BrandedTypes';
import type {BaseChannelAuthService} from '@app/api/channel/services/BaseChannelAuthService';
import type {ThreadViewer} from '@app/api/experiment/ChannelThreadsGate';
import type {Channel} from '@app/api/models/Channel';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {FluxerError} from '@fluxer/errors/src/FluxerError';
import type {ThreadPromotionSource} from '@fluxer/schema/src/domains/channel/ThreadPromotionFields';

export async function getThreadPromotionSource(
	authService: BaseChannelAuthService,
	channel: Channel,
	userId: UserID,
	viewer: ThreadViewer,
): Promise<ThreadPromotionSource | undefined> {
	const lineage: NonNullable<ThreadPromotionSource['lineage']> = [];
	const seen = new Set([channel.id]);
	let source: ThreadPromotionSource | undefined;
	let current = channel;
	while (current.promotionSourceParentId !== null && current.promotionSourceThreadType !== null) {
		const parentId = current.promotionSourceParentId;
		if (seen.has(parentId)) break;
		seen.add(parentId);
		try {
			const parent = await authService.getChannelAuthenticated({
				userId,
				channelId: parentId,
				viewer,
				access: 'visitor_read',
				fresh: true,
			});
			if (parent.channel.guildId !== channel.guildId) break;
			if (!source) {
				const history = await parent.hasPermission(Permissions.READ_MESSAGE_HISTORY);
				source = {
					parent_id: parentId.toString(),
					parent_message_id: history ? (current.promotionSourceMessageId?.toString() ?? null) : null,
					thread_type: current.promotionSourceThreadType,
					parent_name: parent.channel.name,
					thread_name: current.promotionSourceThreadName,
					promoter_id: current.promotionActorId?.toString() ?? null,
				};
			}
			lineage.push({channel_id: parentId.toString(), name: parent.channel.name ?? ''});
			current = parent.channel;
		} catch (error) {
			if (!(error instanceof FluxerError) || error.status >= 500) throw error;
			break;
		}
	}
	if (source && lineage.length > 1) source.lineage = lineage.reverse();
	return source;
}
