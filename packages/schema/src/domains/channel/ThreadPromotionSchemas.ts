// SPDX-License-Identifier: AGPL-3.0-or-later

import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {ChannelResponse} from '@fluxer/schema/src/domains/channel/ChannelSchemas';
import {ThreadPromotionInfo, ThreadPromotionSource} from '@fluxer/schema/src/domains/channel/ThreadPromotionFields';
import {GeneralChannelNameType} from '@fluxer/schema/src/primitives/ChannelValidators';
import {SnowflakeStringType} from '@fluxer/schema/src/primitives/SchemaPrimitives';
import {z} from 'zod';

export const PromoteThreadRequest = z.strictObject({
	idempotency_key: z.uuid(),
	name: GeneralChannelNameType.optional(),
	category_id: SnowflakeStringType.nullable().optional(),
});

export type PromoteThreadRequest = z.infer<typeof PromoteThreadRequest>;

export const PromotedTextChannelResponse = ChannelResponse.extend({
	type: z.literal(ChannelTypes.GUILD_TEXT),
	guild_id: SnowflakeStringType,
	parent_id: SnowflakeStringType.nullable(),
	thread_promotion: ThreadPromotionInfo,
});

export type PromotedTextChannelResponse = z.infer<typeof PromotedTextChannelResponse>;

export const PromoteThreadResponse = z.strictObject({
	status: z.literal('promoted'),
	channel_id: SnowflakeStringType,
	channel: PromotedTextChannelResponse,
	source: ThreadPromotionSource.optional(),
});

export type PromoteThreadResponse = z.infer<typeof PromoteThreadResponse>;

// Client-facing THREAD_PROMOTED dispatch. It intentionally omits `source_parent_update`: that field only
// exists on the gateway RPC ingress (ThreadPromotionIngress) and is translated into a CHANNEL_UPDATE by
// the gateway, so it must not appear in events sent to clients.
export const ThreadPromotedDispatch = z.discriminatedUnion('action', [
	z.strictObject({
		action: z.literal('upsert'),
		guild_id: SnowflakeStringType,
		channel_id: SnowflakeStringType,
		promotion_id: SnowflakeStringType,
		channel: PromotedTextChannelResponse,
		source: ThreadPromotionSource.optional(),
	}),
	z.strictObject({
		action: z.literal('remove_thread_view'),
		guild_id: SnowflakeStringType,
		channel_id: SnowflakeStringType,
		promotion_id: SnowflakeStringType,
	}),
]);

export type ThreadPromotedDispatch = z.infer<typeof ThreadPromotedDispatch>;
