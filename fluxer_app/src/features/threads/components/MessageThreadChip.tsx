// SPDX-License-Identifier: AGPL-3.0-or-later

import type {Channel} from '@app/features/channel/models/Channel';
import {locationTabLinkProps} from '@app/features/desktop_tabs/utils/OpenInLocationTab';
import {isolateBidi} from '@app/features/i18n/utils/BidiIsolate';
import {MESSAGE_COUNT_DESCRIPTOR as D_MESSAGE_COUNT_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import type {Message} from '@app/features/messaging/models/MessagingMessage';
import Messages from '@app/features/messaging/state/MessagingMessages';
import * as NavigationCommands from '@app/features/navigation/commands/NavigationCommands';
import {buildMessageNotificationBody} from '@app/features/notification/utils/MessageNotificationPreview';
import ReadStates from '@app/features/read_state/state/ReadStates';
import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import {openThreadFromEvent, preventShiftSelection, threadRoute} from '@app/features/threads/commands/ThreadNavigation';
import styles from '@app/features/threads/components/MessageThreadChip.module.css';
import {ThreadContextMenu} from '@app/features/threads/components/ThreadContextMenu';
import ChannelThreads from '@app/features/threads/state/ChannelThreads';
import ThreadGuilds from '@app/features/threads/state/ThreadGuilds';
import {findPromotedChannelForMessage} from '@app/features/threads/utils/PromotedChannelLookup';
import * as D from '@app/features/threads/utils/ThreadMessageDescriptors';
import {ChannelContextMenu} from '@app/features/ui/action_menu/ChannelContextMenu';
import * as ContextMenuCommands from '@app/features/ui/commands/ContextMenuCommands';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import {CaretRightIcon} from '@app/features/ui/icons/DirectionalIcons';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import {useLingui} from '@lingui/react/macro';
import {ArrowSquareOutIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';

const PromotedChannelChip = observer(({channel, 'data-flx': dataFlx}: {channel: Channel; 'data-flx'?: string}) => {
	const {i18n} = useLingui();
	const lastMessage = channel.lastMessageId ? Messages.getMessage(channel.id, channel.lastMessageId) : undefined;
	const preview = lastMessage
		? `${NicknameUtils.getNickname(lastMessage.author, channel.guildId, channel.id)}: ${buildMessageNotificationBody(lastMessage, i18n)}`
		: null;
	const channelName = `#${channel.name ?? ''}`;
	const mentions = ReadStates.getMentionCount(channel.id);
	return (
		<FocusRing offset={-2} data-flx={dataFlx ?? 'threads.message-thread-chip.promoted.focus-ring'}>
			<button
				type="button"
				className={clsx(styles.chip, styles.promoted)}
				aria-label={i18n._(D.OPEN_PROMOTED_CHANNEL_DESCRIPTOR, {channel: channelName})}
				onClick={() => NavigationCommands.selectChannel(channel.guildId, channel.id)}
				onContextMenu={(event) =>
					ContextMenuCommands.openFromEvent(event, ({onClose}) => (
						<ChannelContextMenu
							channel={channel}
							onClose={onClose}
							data-flx="threads.message-thread-chip.promoted.channel-context-menu"
						/>
					))
				}
				data-flx="threads.message-thread-chip.promoted.chip.open"
			>
				<span className={styles.row} data-flx="threads.message-thread-chip.promoted.row">
					<ArrowSquareOutIcon
						size={remFromPx(14)}
						weight="bold"
						className={styles.promotedIcon}
						aria-hidden
						data-flx="threads.message-thread-chip.promoted.icon"
					/>
					<span className={styles.name} data-flx="threads.message-thread-chip.promoted.name">
						{i18n._(D.PROMOTED_TO_CHANNEL_DESCRIPTOR, {channel: isolateBidi(channelName)})}
					</span>
					<span className={styles.count} data-flx="threads.message-thread-chip.promoted.count">
						{mentions > 0 && (
							<span className={styles.mentions} data-flx="threads.message-thread-chip.promoted.mentions">
								{mentions}
							</span>
						)}
						<CaretRightIcon size={remFromPx(12)} weight="bold" data-flx="threads.message-thread-chip.promoted.caret" />
					</span>
				</span>
				{preview && (
					<span className={styles.preview} data-flx="threads.message-thread-chip.promoted.preview">
						{preview}
					</span>
				)}
			</button>
		</FocusRing>
	);
});

export const MessageThreadChip = observer(({message}: {message: Message}) => {
	const {i18n} = useLingui();
	const promoted = findPromotedChannelForMessage(message);
	if (promoted) {
		return <PromotedChannelChip channel={promoted} data-flx="threads.message-thread-chip.promoted-channel-chip" />;
	}
	if (!ThreadGuilds.anyActive) return null;
	const thread = ChannelThreads.getThreadForMessage(message.channelId, message.id);
	if (!thread || !ThreadGuilds.isActive(thread.guildId)) return null;
	const lastMessage = thread.lastMessageId ? Messages.getMessage(thread.id, thread.lastMessageId) : undefined;
	let preview: string | null = null;
	if (lastMessage) {
		preview = `${NicknameUtils.getNickname(lastMessage.author, thread.guildId, thread.id)}: ${buildMessageNotificationBody(lastMessage, i18n)}`;
	} else if (thread.messageCount === 0) {
		preview = i18n._(D.NO_RECENT_MESSAGES_DESCRIPTOR);
	}
	return (
		<FocusRing offset={-2} data-flx="threads.message-thread-chip.focus-ring">
			<button
				type="button"
				className={styles.chip}
				onMouseDown={preventShiftSelection}
				onClick={(event) => openThreadFromEvent(thread, event)}
				{...locationTabLinkProps(threadRoute(thread))}
				onContextMenu={(event) =>
					ContextMenuCommands.openFromEvent(event, ({onClose}) => (
						<ThreadContextMenu
							thread={thread}
							onClose={onClose}
							data-flx="threads.message-thread-chip.thread-context-menu"
						/>
					))
				}
				data-flx="threads.message-thread-chip.chip.open"
			>
				<span className={styles.row} data-flx="threads.message-thread-chip.row">
					<span className={styles.name} data-flx="threads.message-thread-chip.name">
						{thread.name}
					</span>
					<span className={styles.count} data-flx="threads.message-thread-chip.count">
						<span data-flx="threads.message-thread-chip.count-label">
							{i18n._(D_MESSAGE_COUNT_DESCRIPTOR, {count: thread.messageCount})}
						</span>
						<CaretRightIcon size={remFromPx(12)} weight="bold" data-flx="threads.message-thread-chip.caret" />
					</span>
				</span>
				{preview && (
					<span className={styles.preview} data-flx="threads.message-thread-chip.preview">
						{preview}
					</span>
				)}
			</button>
		</FocusRing>
	);
});
