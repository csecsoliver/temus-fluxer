// SPDX-License-Identifier: AGPL-3.0-or-later

import {schemaMetadata} from '@fluxer/schema/src/SchemaMetadata';
import {z} from 'zod';

export const TYPING_INDICATOR_TEXT_MAX_LENGTH = 80;

export const TypingIndicatorTextSchema = z
	.string()
	.refine((text) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(text), {
		message: 'Typing text must be a single line of valid Unicode without control characters or bidi controls',
	})
	.trim()
	.max(TYPING_INDICATOR_TEXT_MAX_LENGTH)
	.describe(
		'Optional single-line typing phrase. Leading and trailing whitespace is trimmed. An empty phrase uses the default.',
	)
	.register(schemaMetadata, {preserveEmptyValues: true});

export const TypingIndicatorRequest = z.object({
	custom_text: TypingIndicatorTextSchema.optional(),
});
