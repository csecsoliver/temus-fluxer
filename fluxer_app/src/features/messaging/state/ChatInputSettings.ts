// SPDX-License-Identifier: AGPL-3.0-or-later

import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {makeSyncedField} from '@app/features/user/state/SyncedField';
import {TypingIndicatorTextSchema} from '@fluxer/schema/src/domains/channel/TypingIndicatorSchemas';
import {
	ChatInputSettingsSchema,
	TypingIndicatorSettingsSchema,
} from '@fluxer/schema/src/gen/fluxer/user/preferences/v1/preferences_pb';
import {makeAutoObservable} from 'mobx';

class ChatInputSettingsStore {
	convertEmoticons = false;
	renderComposerAsPlainText = false;
	customTypingIndicatorText = '';

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		initializeStore(this, () =>
			makeSyncedField(this, {
				field: 'chatInput',
				schema: ChatInputSettingsSchema,
				persist: ['convertEmoticons'],
				toMessage: (settings) => ({
					convertEmoticons: settings.convertEmoticons ? true : undefined,
				}),
				applyMessage: (settings, message) => {
					settings.convertEmoticons = message.convertEmoticons ?? false;
				},
			}),
		);
		initializeStore(this, () =>
			makeSyncedField(this, {
				field: 'typingIndicator',
				schema: TypingIndicatorSettingsSchema,
				persist: ['customTypingIndicatorText'],
				toMessage: (settings) => ({customText: settings.customTypingIndicatorText}),
				applyMessage: (settings, message) => {
					settings.customTypingIndicatorText = TypingIndicatorTextSchema.safeParse(message.customText).data ?? '';
				},
			}),
		);
	}

	setConvertEmoticons(value: boolean): void {
		this.convertEmoticons = value;
	}

	setCustomTypingIndicatorText(value: string): void {
		const result = TypingIndicatorTextSchema.safeParse(value);
		if (result.success) {
			this.customTypingIndicatorText = result.data;
		}
	}
}

export default new ChatInputSettingsStore();
