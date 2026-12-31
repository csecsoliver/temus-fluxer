// SPDX-License-Identifier: AGPL-3.0-or-later

import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {SnowflakeStringType} from '@fluxer/schema/src/primitives/SchemaPrimitives';
import {z} from 'zod';

export const ThreadPromotionInfo = z.strictObject({
	promotion_id: SnowflakeStringType,
	starter_message_id: SnowflakeStringType.nullable(),
	promoted_at: z.iso.datetime(),
});

export type ThreadPromotionInfo = z.infer<typeof ThreadPromotionInfo>;

export const ThreadPromotionLineageEntry = z.strictObject({
	channel_id: SnowflakeStringType,
	name: z.string(),
});

export type ThreadPromotionLineageEntry = z.infer<typeof ThreadPromotionLineageEntry>;

export const ThreadPromotionSource = z.strictObject({
	parent_id: SnowflakeStringType,
	parent_message_id: SnowflakeStringType.nullable(),
	thread_type: z.union([
		z.literal(ChannelTypes.ANNOUNCEMENT_THREAD),
		z.literal(ChannelTypes.PUBLIC_THREAD),
		z.literal(ChannelTypes.PRIVATE_THREAD),
	]),
	parent_name: z.string().nullable().optional(),
	thread_name: z.string().nullable().optional(),
	promoter_id: SnowflakeStringType.nullable().optional(),
	lineage: z.array(ThreadPromotionLineageEntry).optional(),
});

export type ThreadPromotionSource = z.infer<typeof ThreadPromotionSource>;

export const PromotedChannelLink = z.strictObject({
	id: SnowflakeStringType,
	guild_id: SnowflakeStringType,
});

export type PromotedChannelLink = z.infer<typeof PromotedChannelLink>;
