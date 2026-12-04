// SPDX-License-Identifier: AGPL-3.0-or-later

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
	const text = draft ?? savedText;
	const parsed = TypingIndicatorTextSchema.safeParse(text);
	const canSave = parsed.success && parsed.data !== savedText;
	const user = Users.getCurrentUser();
	const displayName = user ? getDisplayName(user) : '';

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
			<Input
				label={i18n._(CUSTOM_TYPING_INDICATOR_DESCRIPTOR)}
				value={text}
				onChange={(event) => setDraft(event.currentTarget.value)}
				maxLength={TYPING_INDICATOR_TEXT_MAX_LENGTH}
				placeholder={t({
					message: 'is composing a reply…',
					comment: 'Example custom typing indicator phrase. This fragment appears after the user’s display name.',
				})}
				aria-describedby={descriptionId}
				autoComplete="off"
				error={parsed.success ? undefined : t`Enter a single line of plain text.`}
				footer={
					<p
						id={descriptionId}
						className={styles.typingIndicatorDescription}
						data-flx="user.chat-settings-tab.input-tab.typing-indicator.description"
					>
						{i18n._(CUSTOM_TYPING_INDICATOR_DESCRIPTION)}
					</p>
				}
				data-flx="user.chat-settings-tab.input-tab.typing-indicator.input"
			/>
			{displayName && parsed.success && (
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
					{parsed.data ? (
						<>
							<bdi data-flx="user.chat-settings-tab.input-tab.typing-indicator.preview-name">{displayName}</bdi>{' '}
							<bdi data-flx="user.chat-settings-tab.input-tab.typing-indicator.preview-phrase">{parsed.data}</bdi>
						</>
					) : (
						<span data-flx="user.chat-settings-tab.input-tab.typing-indicator.preview-default">
							{getDefaultSingleTypingText(i18n, displayName)}
						</span>
					)}
				</p>
			)}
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
