// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	DEFAULT_TYPING_INDICATOR_PRESETS,
	normalizeTypingIndicatorPresets,
	TYPING_INDICATOR_PRESETS_MAX_COUNT,
	TYPING_INDICATOR_TEXT_MAX_LENGTH,
	TYPING_INDICATOR_TEXT_RAW_MAX_LENGTH,
	TypingIndicatorPresetSchema,
	TypingIndicatorTextSchema,
} from '@fluxer/schema/src/domains/channel/TypingIndicatorSchemas';
import {describe, expect, test} from 'vitest';

describe('TypingIndicatorSchemas', () => {
	test('accepts all built-in default presets', () => {
		expect(DEFAULT_TYPING_INDICATOR_PRESETS.length).toBeGreaterThan(0);
		for (const preset of DEFAULT_TYPING_INDICATOR_PRESETS) {
			expect(TypingIndicatorPresetSchema.parse(preset)).toBe(preset);
		}
	});

	test('trims, collapses internal whitespace, and allows empty text to mean default', () => {
		expect(TypingIndicatorTextSchema.parse('')).toBe('');
		expect(TypingIndicatorTextSchema.parse('   ')).toBe('');
		expect(TypingIndicatorTextSchema.parse('  is   meowing...  ')).toBe('is meowing...');
		expect(TypingIndicatorTextSchema.parse('כותב עכשיו 👩‍💻 ✍️')).toBe('כותב עכשיו 👩‍💻 ✍️');
	});

	test('rejects invisible fillers, control/bidi/tag chars, excessive combining marks, and oversized input', () => {
		const invalidInputs = [
			'\u200b',
			'\u200c',
			'\u200d',
			'\u2060',
			'\u2800',
			'\u3164',
			'\u034f',
			'\uffa0',
			'\ufeff',
			'hi\u{E0041}',
			'typing\n',
			'typing\tnow',
			'typing\u202enow',
			'a\u0301\u0301\u0301\u0301',
			'a'.repeat(TYPING_INDICATOR_TEXT_MAX_LENGTH + 1),
			' '.repeat(TYPING_INDICATOR_TEXT_RAW_MAX_LENGTH) + 'a',
		];
		for (const input of invalidInputs) {
			expect(TypingIndicatorTextSchema.safeParse(input).success, `expected invalid: ${JSON.stringify(input)}`).toBe(
				false,
			);
		}
	});

	test('normalizes, deduplicates, and caps presets', () => {
		expect(
			normalizeTypingIndicatorPresets(['  is  meowing... ', 'is meowing...', '', '\u200b', 'is barking...']),
		).toEqual(['is meowing...', 'is barking...']);
		const many = Array.from({length: TYPING_INDICATOR_PRESETS_MAX_COUNT + 10}, (_, i) => `preset ${i}`);
		expect(normalizeTypingIndicatorPresets(many)).toHaveLength(TYPING_INDICATOR_PRESETS_MAX_COUNT);
	});
});
