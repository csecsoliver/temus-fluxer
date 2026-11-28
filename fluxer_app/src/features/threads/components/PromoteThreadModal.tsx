// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import * as Modal from '@app/features/app/components/dialogs/Modal';
import {useFormSubmit} from '@app/features/app/hooks/useFormSubmit';
import channelStyles from '@app/features/channel/components/modals/ChannelCreateModal.module.css';
import type {Channel} from '@app/features/channel/models/Channel';
import Channels from '@app/features/channel/state/Channels';
import {isolateBidi} from '@app/features/i18n/utils/BidiIsolate';
import {CANCEL_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import * as NavigationCommands from '@app/features/navigation/commands/NavigationCommands';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import Permission from '@app/features/permissions/state/Permission';
import * as ThreadCommands from '@app/features/threads/commands/ThreadCommands';
import styles from '@app/features/threads/components/PromoteThreadModal.module.css';
import * as D from '@app/features/threads/utils/ThreadMessageDescriptors';
import {
	extractPromotionNameSuggestions,
	PROMOTED_CHANNEL_NAME_MAX_LENGTH,
	resolvePromotionVisibility,
	suggestPromotedChannelName,
} from '@app/features/threads/utils/ThreadPromotionUtils';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Form} from '@app/features/ui/components/form/Form';
import {Combobox} from '@app/features/ui/components/form/FormCombobox';
import {Input} from '@app/features/ui/components/form/FormInput';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {useLingui} from '@lingui/react/macro';
import {CheckCircleIcon, GlobeSimpleIcon, LockSimpleIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import {useEffect, useMemo, useRef, useState} from 'react';
import {Controller, useForm} from 'react-hook-form';

const NO_CATEGORY = '';

interface PromoteThreadFormInputs {
	name: string;
	category_id: string;
}

/**
 * Promotions fail closed: a private thread, or a thread under a channel/category hidden from @everyone, always becomes
 * a private channel. The modal only reports this; it is never a toggle.
 */
export function isPromotionLockedPrivate(thread: Channel, parent: Channel | undefined): boolean {
	const category = parent?.parentId ? Channels.getChannel(parent.parentId) : undefined;
	return (
		resolvePromotionVisibility({
			isPrivateThread: thread.isPrivateThread(),
			parent,
			parentCategory: category,
			targetCategory: undefined,
		}) === 'locked-private'
	);
}

function channelLabel(channel: Channel | undefined): string {
	return channel?.name ? `#${channel.name}` : '#';
}

export const PromoteThreadModal = observer(({threadId}: {threadId: string}) => {
	const {i18n} = useLingui();
	const current = Channels.getChannel(threadId);
	const threadStillThread = current?.isThread() === true;
	// Keep rendering the thread as it was when the modal opened: a gateway THREAD_PROMOTED may land while the request
	// is still in flight, and the modal should keep showing its submitting state rather than flip to channel facts.
	const snapshotRef = useRef<Channel | undefined>(threadStillThread ? current : undefined);
	if (threadStillThread) snapshotRef.current = current;
	const thread = snapshotRef.current;
	const submittingRef = useRef(false);
	const parent = thread?.parentId ? Channels.getChannel(thread.parentId) : undefined;
	const guildId = thread?.guildId;
	const idempotencyStateRef = useRef<{intent: string; key: string} | null>(null);
	const defaultCategoryId = parent?.parentId ?? NO_CATEGORY;
	const form = useForm<PromoteThreadFormInputs>({
		defaultValues: {
			name: suggestPromotedChannelName(thread?.name),
			category_id: defaultCategoryId,
		},
	});
	const [nameSuggestions, setNameSuggestions] = useState<Array<string>>([]);
	const guildChannels = guildId ? Channels.getGuildChannels(guildId) : [];
	const categoryOptions = useMemo(() => {
		const options: Array<{value: string; label: string}> = [
			{value: NO_CATEGORY, label: i18n._(D.PROMOTE_NO_CATEGORY_DESCRIPTOR)},
		];
		for (const channel of guildChannels) {
			if (!channel.isGuildCategory()) continue;
			if (channel.id !== defaultCategoryId && !Permission.can(Permissions.MANAGE_CHANNELS, channel)) continue;
			options.push({value: channel.id, label: channel.name ?? channel.id});
		}
		return options;
	}, [guildChannels, defaultCategoryId, i18n]);
	useEffect(() => {
		if (!threadStillThread && !submittingRef.current) ModalCommands.pop();
	}, [threadStillThread]);
	const onSubmit = async (data: PromoteThreadFormInputs) => {
		if (!thread || !guildId || submittingRef.current) return;
		const name = data.name.trim();
		const categoryId = data.category_id === NO_CATEGORY ? null : data.category_id;
		const intent = JSON.stringify([name, categoryId]);
		if (idempotencyStateRef.current?.intent !== intent) {
			idempotencyStateRef.current = {intent, key: crypto.randomUUID()};
		}
		submittingRef.current = true;
		let promoted: Channel | undefined;
		try {
			promoted = await ThreadCommands.promoteThread(thread, {
				idempotency_key: idempotencyStateRef.current.key,
				...(name.length > 0 ? {name} : {}),
				category_id: categoryId,
			});
		} catch (error) {
			submittingRef.current = false;
			if (Channels.getChannel(threadId)?.isThread() === false) ModalCommands.pop();
			setNameSuggestions(extractPromotionNameSuggestions(error));
			throw error;
		}
		setNameSuggestions([]);
		ModalCommands.pop();
		const channelId = promoted?.id ?? thread.id;
		if (!RouterUtils.getCurrentPath().startsWith(Routes.guildChannel(guildId, channelId))) {
			NavigationCommands.selectChannel(guildId, channelId);
		}
		ToastCommands.success(
			i18n._(D.THREAD_PROMOTED_TOAST_DESCRIPTOR, {threadName: isolateBidi(promoted?.name ?? thread.name ?? name)}),
		);
	};
	const {handleSubmit} = useFormSubmit({form, onSubmit, defaultErrorField: 'name'});
	const selectedCategoryId = form.watch('category_id');
	const applyNameSuggestion = (suggestion: string) => {
		form.setValue('name', suggestion, {shouldDirty: true, shouldValidate: true});
		form.clearErrors('name');
		setNameSuggestions([]);
	};
	if (!thread) return null;
	const parentCategory = parent?.parentId ? Channels.getChannel(parent.parentId) : undefined;
	const targetCategory = selectedCategoryId !== NO_CATEGORY ? Channels.getChannel(selectedCategoryId) : undefined;
	const visibility = resolvePromotionVisibility({
		isPrivateThread: thread.isPrivateThread(),
		parent,
		parentCategory,
		targetCategory,
	});
	const lockedPrivate = visibility === 'locked-private';
	const categoryRestricted = visibility === 'category-restricted';
	const parentLabel = isolateBidi(channelLabel(parent));
	const categoryLabel = targetCategory?.name != null ? isolateBidi(targetCategory.name) : '';
	let visibilityValue: string;
	let visibilityHint: string;
	if (lockedPrivate) {
		visibilityValue = i18n._(D.PROMOTE_VISIBILITY_PRIVATE_DESCRIPTOR);
		visibilityHint = i18n._(D.PROMOTE_VISIBILITY_PRIVATE_HINT_DESCRIPTOR);
	} else if (categoryRestricted) {
		visibilityValue = i18n._(D.PROMOTE_VISIBILITY_CATEGORY_DESCRIPTOR, {category: categoryLabel});
		visibilityHint = i18n._(D.PROMOTE_VISIBILITY_CATEGORY_HINT_DESCRIPTOR, {category: categoryLabel});
	} else {
		visibilityValue = i18n._(D.PROMOTE_VISIBILITY_PUBLIC_DESCRIPTOR, {parent: parentLabel});
		visibilityHint = i18n._(D.PROMOTE_VISIBILITY_PUBLIC_HINT_DESCRIPTOR);
	}
	return (
		<Modal.Root size="small" centered data-flx="threads.promote-thread-modal.modal-root">
			<Form form={form} onSubmit={handleSubmit} data-flx="threads.promote-thread-modal.form.submit">
				<Modal.Header
					title={i18n._(D.PROMOTE_THREAD_TITLE_DESCRIPTOR)}
					data-flx="threads.promote-thread-modal.modal-header"
				/>
				<Modal.Content contentClassName={channelStyles.content} data-flx="threads.promote-thread-modal.modal-content">
					<p className={styles.intro} data-flx="threads.promote-thread-modal.intro">
						{i18n._(D.PROMOTE_THREAD_INTRO_DESCRIPTOR, {threadName: isolateBidi(thread.name ?? '')})}
					</p>
					<Input
						data-flx="threads.promote-thread-modal.input.name"
						{...form.register('name', {
							onChange: () => {
								setNameSuggestions([]);
								form.clearErrors('name');
							},
						})}
						autoComplete="off"
						autoFocus={true}
						error={form.formState.errors.name?.message}
						label={i18n._(D.PROMOTE_CHANNEL_NAME_DESCRIPTOR)}
						maxLength={PROMOTED_CHANNEL_NAME_MAX_LENGTH}
						minLength={1}
						required={true}
					/>
					{nameSuggestions.length > 0 && (
						<div className={styles.suggestions} data-flx="threads.promote-thread-modal.suggestions">
							<span className={styles.suggestionsLabel} data-flx="threads.promote-thread-modal.suggestions-label">
								{i18n._(D.PROMOTE_NAME_SUGGESTIONS_DESCRIPTOR)}
							</span>
							<div className={styles.suggestionPills} data-flx="threads.promote-thread-modal.suggestion-pills">
								{nameSuggestions.map((suggestion) => (
									<button
										key={suggestion}
										type="button"
										className={styles.suggestionPill}
										onClick={() => applyNameSuggestion(suggestion)}
										aria-label={i18n._(D.PROMOTE_NAME_SUGGESTION_USE_DESCRIPTOR, {name: suggestion})}
										data-flx="threads.promote-thread-modal.suggestion-pill"
									>
										#{suggestion}
									</button>
								))}
							</div>
						</div>
					)}
					<Controller
						name="category_id"
						control={form.control}
						render={({field}) => (
							<Combobox
								label={i18n._(D.PROMOTE_CATEGORY_DESCRIPTOR)}
								value={field.value}
								options={categoryOptions}
								onChange={field.onChange}
								error={form.formState.errors.category_id?.message}
								isSearchable={categoryOptions.length > 8}
								data-flx="threads.promote-thread-modal.combobox.category"
							/>
						)}
						data-flx="threads.promote-thread-modal.controller.category"
					/>
					<section className={channelStyles.section} data-flx="threads.promote-thread-modal.visibility-section">
						<h3 className={channelStyles.sectionLabel} data-flx="threads.promote-thread-modal.visibility-label">
							{i18n._(D.PROMOTE_VISIBILITY_DESCRIPTOR)}
						</h3>
						<div
							className={styles.visibilityRow}
							data-locked-private={lockedPrivate}
							data-visibility={visibility}
							data-flx="threads.promote-thread-modal.visibility-row"
						>
							{lockedPrivate || categoryRestricted ? (
								<LockSimpleIcon
									weight="fill"
									className={styles.visibilityIcon}
									aria-hidden
									data-flx={
										lockedPrivate
											? 'threads.promote-thread-modal.lock-icon'
											: 'threads.promote-thread-modal.category-lock-icon'
									}
								/>
							) : (
								<GlobeSimpleIcon
									className={styles.visibilityIcon}
									aria-hidden
									data-flx="threads.promote-thread-modal.globe-icon"
								/>
							)}
							<span className={styles.visibilityText} data-flx="threads.promote-thread-modal.visibility-text">
								<span className={styles.visibilityValue} data-flx="threads.promote-thread-modal.visibility-value">
									{visibilityValue}
								</span>
								<span className={styles.visibilityHint} data-flx="threads.promote-thread-modal.visibility-hint">
									{visibilityHint}
								</span>
							</span>
						</div>
					</section>
					<section className={channelStyles.section} data-flx="threads.promote-thread-modal.summary-section">
						<h3 className={channelStyles.sectionLabel} data-flx="threads.promote-thread-modal.summary-label">
							{i18n._(D.PROMOTE_SUMMARY_TITLE_DESCRIPTOR)}
						</h3>
						<ul className={styles.summaryList} data-flx="threads.promote-thread-modal.summary-list">
							{[
								i18n._(D.PROMOTE_SUMMARY_HISTORY_DESCRIPTOR),
								i18n._(D.PROMOTE_SUMMARY_READ_STATE_DESCRIPTOR),
								i18n._(D.PROMOTE_SUMMARY_NOTIFICATIONS_DESCRIPTOR),
								i18n._(D.PROMOTE_SUMMARY_THREADS_DESCRIPTOR),
								i18n._(D.PROMOTE_SUMMARY_PARENT_DESCRIPTOR, {parent: parentLabel}),
							].map((text) => (
								<li key={text} className={styles.summaryItem} data-flx="threads.promote-thread-modal.summary-item">
									<CheckCircleIcon
										weight="fill"
										className={styles.summaryIcon}
										aria-hidden
										data-flx="threads.promote-thread-modal.summary-icon"
									/>
									<span>{text}</span>
								</li>
							))}
						</ul>
					</section>
					<p className={styles.warning} data-flx="threads.promote-thread-modal.warning">
						{i18n._(D.PROMOTE_IRREVERSIBLE_DESCRIPTOR)}
					</p>
				</Modal.Content>
				<Modal.Footer data-flx="threads.promote-thread-modal.modal-footer">
					<Button onClick={ModalCommands.pop} variant="secondary" data-flx="threads.promote-thread-modal.button.cancel">
						{i18n._(CANCEL_DESCRIPTOR)}
					</Button>
					<Button
						type="submit"
						submitting={form.formState.isSubmitting}
						data-flx="threads.promote-thread-modal.button.submit"
					>
						{i18n._(D.PROMOTE_THREAD_DESCRIPTOR)}
					</Button>
				</Modal.Footer>
			</Form>
		</Modal.Root>
	);
});

export function openPromoteThreadModal(thread: Channel): void {
	ModalCommands.push(
		ModalCommands.modal(() => <PromoteThreadModal threadId={thread.id} data-flx="threads.promote-thread-modal.open" />),
	);
}
