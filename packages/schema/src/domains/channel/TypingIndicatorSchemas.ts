// SPDX-License-Identifier: AGPL-3.0-or-later

import {schemaMetadata} from '@fluxer/schema/src/SchemaMetadata';
import {z} from 'zod';

export const TYPING_INDICATOR_TEXT_MAX_LENGTH = 80;
export const TYPING_INDICATOR_TEXT_RAW_MAX_LENGTH = 160;
export const TYPING_INDICATOR_PRESETS_MAX_COUNT = 50;

export const DEFAULT_TYPING_INDICATOR_PRESETS = Object.freeze([
	'is meowing...',
	'is barking...',
	'is yapping...',
	'is babbling...',
	'is cooking...',
	'is scheming...',
	'is pondering...',
	'is ranting...',
	'is plotting...',
	'is scribbling...',
	'is vibrating...',
	'is typing furiously...',
] as const);

const DISALLOWED_TYPING_CHARS_RE =
	/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}\u{E0000}-\u{E007F}\u115F\u1160\u200B\u200C\u2060\u2800\u3164\uFEFF\uFFA0]|\u034F/u;
const EXCESSIVE_COMBINING_MARKS_RE = /\p{M}{4,}/u;
const VISIBLE_CHAR_RE = /[\p{L}\p{N}\p{P}\p{S}]/u;

export const TypingIndicatorTextSchema = z
	.string()
	.max(TYPING_INDICATOR_TEXT_RAW_MAX_LENGTH)
	.refine((text) => !DISALLOWED_TYPING_CHARS_RE.test(text), {
		message: 'Typing text must be a single line of valid Unicode without control, bidi, or invisible filler characters',
	})
	.transform((text) => text.replace(/\p{White_Space}+/gu, ' ').trim())
	.refine((text) => !EXCESSIVE_COMBINING_MARKS_RE.test(text), {
		message: 'Typing text contains too many consecutive combining marks',
	})
	.refine((text) => text.length <= TYPING_INDICATOR_TEXT_MAX_LENGTH, {
		message: `Typing text must be at most ${TYPING_INDICATOR_TEXT_MAX_LENGTH} characters`,
	})
	.refine((text) => text.length === 0 || VISIBLE_CHAR_RE.test(text), {
		message: 'Typing text must contain at least one visible character',
	})
	.describe(
		'Optional single-line visible typing phrase. Leading/trailing whitespace is trimmed and internal whitespace is collapsed. An empty phrase uses the default.',
	)
	.register(schemaMetadata, {preserveEmptyValues: true});

export const TypingIndicatorPresetSchema = TypingIndicatorTextSchema.refine((text) => text.length > 0, {
	message: 'Typing preset must not be empty',
}).describe('Single-line visible typing indicator preset phrase');

const TypingIndicatorPresetResponseSchema = z
	.string()
	.min(1)
	.max(TYPING_INDICATOR_TEXT_MAX_LENGTH)
	.describe('Single-line visible typing indicator preset phrase');

export const TypingIndicatorsConfigSchema = z.object({
	presets: z
		.array(TypingIndicatorPresetResponseSchema)
		.max(TYPING_INDICATOR_PRESETS_MAX_COUNT)
		.describe('Admin-managed list of premade typing indicator phrases users can select'),
	allow_custom_text: z
		.boolean()
		.describe('Whether users may also enter arbitrary custom typing indicator phrases outside the premade list'),
});

export type TypingIndicatorsConfig = z.infer<typeof TypingIndicatorsConfigSchema>;

export const TypingIndicatorsConfigUpdateRequest = z.object({
	presets: z
		.array(TypingIndicatorPresetSchema)
		.max(TYPING_INDICATOR_PRESETS_MAX_COUNT)
		.optional()
		.describe('Updated list of premade typing indicator phrases'),
	allow_custom_text: z
		.boolean()
		.optional()
		.describe('Whether users may also enter arbitrary custom typing indicator phrases outside the premade list'),
});

export type TypingIndicatorsConfigUpdate = z.infer<typeof TypingIndicatorsConfigUpdateRequest>;

export function normalizeTypingIndicatorPresets(presets: ReadonlyArray<string>): Array<string> {
	const seen = new Set<string>();
	const result: Array<string> = [];
	for (const raw of presets) {
		const parsed = TypingIndicatorPresetSchema.safeParse(raw);
		if (!parsed.success) continue;
		if (seen.has(parsed.data)) continue;
		seen.add(parsed.data);
		result.push(parsed.data);
		if (result.length >= TYPING_INDICATOR_PRESETS_MAX_COUNT) break;
	}
	return result;
}

export const TypingIndicatorRequest = z.object({
	custom_text: TypingIndicatorTextSchema.optional(),
});
