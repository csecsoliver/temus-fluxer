// SPDX-License-Identifier: AGPL-3.0-or-later

import {ChannelIcon} from '@app/features/channel/components/ChannelIcon';
import type {Channel} from '@app/features/channel/models/Channel';
import {getPostForum} from '@app/features/forum/utils/ForumChannelUtils';
import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import {openPromoteThreadModal} from '@app/features/threads/components/PromoteThreadModal';
import styles from '@app/features/threads/components/ThreadWelcomeSection.module.css';
import {canPromoteThreadChannel} from '@app/features/threads/utils/ThreadActionRules';
import * as D from '@app/features/threads/utils/ThreadMessageDescriptors';
import {Button} from '@app/features/ui/button/Button';
import Users from '@app/features/user/state/Users';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import {useLingui} from '@lingui/react/macro';
import {ArrowSquareOutIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';

export const ThreadWelcomeSection = observer(({thread}: {thread: Channel}) => {
	const {i18n} = useLingui();
	const forum = getPostForum(thread);
	const owner = !forum && thread.ownerId ? Users.getUser(thread.ownerId) : null;
	return (
		<div className={styles.container} data-flx="threads.thread-welcome-section.container">
			<div className={styles.icon} data-flx="threads.thread-welcome-section.icon">
				<ChannelIcon
					channel={thread}
					className={styles.iconGlyph}
					data-flx="threads.thread-welcome-section.icon-glyph"
				/>
			</div>
			<h1 className={styles.heading} data-flx="threads.thread-welcome-section.heading">
				{thread.name}
			</h1>
			{owner && (
				<p className={styles.description} data-flx="threads.thread-welcome-section.description">
					{i18n._(D.THREAD_STARTED_BY_DESCRIPTOR, {
						name: NicknameUtils.getNickname(owner, thread.guildId, thread.id),
					})}
				</p>
			)}
			{!forum && canPromoteThreadChannel(thread) && (
				<div className={styles.actions} data-flx="threads.thread-welcome-section.actions">
					<Button
						small
						fitContent
						variant="secondary"
						leftIcon={
							<ArrowSquareOutIcon size={remFromPx(16)} data-flx="threads.thread-welcome-section.promote-icon" />
						}
						onClick={() => openPromoteThreadModal(thread)}
						data-flx="threads.thread-welcome-section.button.promote"
					>
						{i18n._(D.PROMOTE_THREAD_DESCRIPTOR)}
					</Button>
				</div>
			)}
		</div>
	);
});
