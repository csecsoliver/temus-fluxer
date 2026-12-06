// SPDX-License-Identifier: AGPL-3.0-or-later

import RuntimeConfig from '@app/features/app/state/RuntimeConfig';
import ChatInputSettings from '@app/features/messaging/state/ChatInputSettings';
import {getDefaultSingleTypingText} from '@app/features/typing/rolling/RollingTypingText';
import {Button} from '@app/features/ui/button/Button';
import {Input} from '@app/features/ui/components/form/FormInput';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import styles from '@app/features/user/components/modals/tabs/chat_settings_tab/ChatSettingsTabInputTab.module.css';
import {
	CUSTOM_TYPING_INDICATOR_DESCRIPTION,
	CUSTOM_TYPING_INDICATOR_DESCRIPTOR,
} from '@app/features/user/components/settings_utils/section_registry/SharedDescriptors';
import AdvancedSettings from '@app/features/user/state/AdvancedSettings';
import Users from '@app/features/user/state/Users';
import {getDisplayName} from '@app/features/user/utils/NicknameUtils';
import {
	CONVERT_EMOTICONS_TO_EMOJI_DESCRIPTOR,
	KEEP_ATTACHMENTS_WHEN_CLEARING_AN_EDIT_DESCRIPTOR,
} from '@app/features/user/utils/UserMessageDescriptors';
import {
	TYPING_INDICATOR_TEXT_MAX_LENGTH,
	TypingIndicatorTextSchema,
} from '@fluxer/schema/src/domains/channel/TypingIndicatorSchemas';
import {Trans, useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import {type FC, useId, useState} from 'react';

interface InputSwitchControlProps {
	compact?: boolean;
}

export const ConvertEmoticonsControl: FC<InputSwitchControlProps> = observer(({compact = false}) => {
	const {i18n} = useLingui();
	const label = i18n._(CONVERT_EMOTICONS_TO_EMOJI_DESCRIPTOR);
	return (
		<Switch
			ariaLabel={label}
			label={compact ? undefined : label}
			value={ChatInputSettings.convertEmoticons}
			onChange={ChatInputSettings.setConvertEmoticons}
			compact={compact}
			data-flx="user.chat-settings-tab.input-tab.convert-emoticons-control.switch"
		/>
	);
});

export const KeepAttachmentsOnEmptyEditControl: FC = observer(() => {
	const {i18n} = useLingui();
	const label = i18n._(KEEP_ATTACHMENTS_WHEN_CLEARING_AN_EDIT_DESCRIPTOR);
	return (
		<Switch
			ariaLabel={label}
			value={AdvancedSettings.keepAttachmentsOnEmptyMessageEdit}
			onChange={AdvancedSettings.setKeepAttachmentsOnEmptyMessageEdit}
			compact
			data-flx="user.chat-settings-tab.input-tab.keep-attachments-on-empty-edit-control.switch"
		/>
	);
});

const CustomTypingIndicatorControl = observer(() => {
	const {i18n, t} = useLingui();
	const descriptionId = useId();
	const [draft, setDraft] = useState<string | null>(null);
	const savedText = ChatInputSettings.customTypingIndicatorText;
	const {presets, allow_custom_text: allowCustomText} = RuntimeConfig.typingIndicators;
	const isPresetSelected = savedText === '' || presets.includes(savedText);
	const text = draft ?? savedText;
	const parsed = TypingIndicatorTextSchema.safeParse(text);
	const canSave = allowCustomText && parsed.success && parsed.data !== savedText;
	let previewPhrase = '';
	if (allowCustomText) {
		previewPhrase = parsed.success ? parsed.data : savedText;
	} else if (isPresetSelected) {
		previewPhrase = savedText;
	}
	const user = Users.getCurrentUser();
	const displayName = user ? getDisplayName(user) : '';

	const selectPreset = (preset: string) => {
		ChatInputSettings.setCustomTypingIndicatorText(preset);
		setDraft(null);
	};

	return (
		<form
			className={styles.typingIndicatorForm}
			onSubmit={(event) => {
				event.preventDefault();
				if (canSave) {
					ChatInputSettings.setCustomTypingIndicatorText(parsed.data);
					setDraft(null);
				}
			}}
			data-flx="user.chat-settings-tab.input-tab.typing-indicator.form"
		>
			<div
				className={styles.typingIndicatorHeader}
				data-flx="user.chat-settings-tab.chat-settings-tab-input-tab.custom-typing-indicator-control.typing-indicator-header"
			>
				<span
					className={styles.typingIndicatorLabel}
					data-flx="user.chat-settings-tab.chat-settings-tab-input-tab.custom-typing-indicator-control.typing-indicator-label"
				>
					{i18n._(CUSTOM_TYPING_INDICATOR_DESCRIPTOR)}
				</span>
				<p
					id={descriptionId}
					className={styles.typingIndicatorDescription}
					data-flx="user.chat-settings-tab.input-tab.typing-indicator.description"
				>
					{i18n._(CUSTOM_TYPING_INDICATOR_DESCRIPTION)}
				</p>
			</div>

			<div
				className={styles.typingIndicatorPresetGrid}
				role="radiogroup"
				aria-label={i18n._(CUSTOM_TYPING_INDICATOR_DESCRIPTOR)}
				aria-describedby={descriptionId}
				data-flx="user.chat-settings-tab.input-tab.typing-indicator.presets"
			>
				<button
					type="button"
					role="radio"
					aria-checked={savedText === '' || (!allowCustomText && !isPresetSelected)}
					className={`${styles.typingIndicatorPresetButton} ${
						savedText === '' || (!allowCustomText && !isPresetSelected)
							? styles.typingIndicatorPresetButtonSelected
							: ''
					}`}
					onClick={() => selectPreset('')}
					data-flx="user.chat-settings-tab.input-tab.typing-indicator.preset-default"
				>
					<Trans>Default (is typing…)</Trans>
				</button>
				{presets.map((preset) => {
					const selected = savedText === preset;
					return (
						<button
							key={preset}
							type="button"
							role="radio"
							aria-checked={selected}
							className={`${styles.typingIndicatorPresetButton} ${
								selected ? styles.typingIndicatorPresetButtonSelected : ''
							}`}
							onClick={() => selectPreset(preset)}
							data-flx="user.chat-settings-tab.input-tab.typing-indicator.preset-option"
						>
							{preset}
						</button>
					);
				})}
			</div>

			{!allowCustomText && savedText !== '' && !isPresetSelected && (
				<p className={styles.typingIndicatorNote} data-flx="user.chat-settings-tab.input-tab.typing-indicator.note">
					<Trans>
						Your previously saved custom phrase is not enabled on this instance. The default typing indicator will be
						shown until you pick a preset.
					</Trans>
				</p>
			)}

			{allowCustomText && (
				<div
					className={styles.typingIndicatorCustomSection}
					data-flx="user.chat-settings-tab.chat-settings-tab-input-tab.custom-typing-indicator-control.typing-indicator-custom-section"
				>
					<Input
						label={t`Custom phrase`}
						value={text}
						onChange={(event) => setDraft(event.currentTarget.value)}
						maxLength={TYPING_INDICATOR_TEXT_MAX_LENGTH}
						placeholder={t({
							message: 'is composing a reply…',
							comment: 'Example custom typing indicator phrase. This fragment appears after the user’s display name.',
						})}
						aria-describedby={descriptionId}
						autoComplete="off"
						error={parsed.success ? undefined : t`Enter a single line of visible plain text.`}
						footer={
							<div
								className={styles.typingIndicatorFooterRow}
								data-flx="user.chat-settings-tab.chat-settings-tab-input-tab.custom-typing-indicator-control.typing-indicator-footer-row"
							>
								<span
									className={styles.typingIndicatorCounter}
									data-flx="user.chat-settings-tab.chat-settings-tab-input-tab.custom-typing-indicator-control.typing-indicator-counter"
								>
									{text.length}/{TYPING_INDICATOR_TEXT_MAX_LENGTH}
								</span>
							</div>
						}
						data-flx="user.chat-settings-tab.input-tab.typing-indicator.input"
					/>
					<Button
						className={styles.typingIndicatorSave}
						compact
						fitContent
						type="submit"
						disabled={!canSave}
						data-flx="user.chat-settings-tab.input-tab.typing-indicator.save"
					>
						<Trans>Save</Trans>
					</Button>
				</div>
			)}

			{displayName && (
				<p
					className={styles.typingIndicatorPreview}
					data-flx="user.chat-settings-tab.input-tab.typing-indicator.preview"
				>
					<span
						className={styles.typingIndicatorPreviewLabel}
						data-flx="user.chat-settings-tab.input-tab.typing-indicator.preview-label"
					>
						<Trans>Preview</Trans>
					</span>
					{previewPhrase ? (
						<>
							<bdi data-flx="user.chat-settings-tab.input-tab.typing-indicator.preview-name">{displayName}</bdi>{' '}
							<bdi data-flx="user.chat-settings-tab.input-tab.typing-indicator.preview-phrase">{previewPhrase}</bdi>
						</>
					) : (
						<span data-flx="user.chat-settings-tab.input-tab.typing-indicator.preview-default">
							{getDefaultSingleTypingText(i18n, displayName)}
						</span>
					)}
				</p>
			)}
		</form>
	);
});

export const InputTabContent: FC = observer(() => {
	return (
		<>
			<ConvertEmoticonsControl data-flx="user.chat-settings-tab.input-tab.input-tab-content.convert-emoticons" />
			<CustomTypingIndicatorControl data-flx="user.chat-settings-tab.input-tab.input-tab-content.custom-typing-indicator-control" />
		</>
	);
});
