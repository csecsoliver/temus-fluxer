// SPDX-License-Identifier: AGPL-3.0-or-later

import {msg} from '@lingui/core/macro';

export const THREADS_DESCRIPTOR = msg({
	message: 'Threads',
	comment: 'Title of the thread browser and label of the threads button in the channel header.',
});
export const CREATE_THREAD_DESCRIPTOR = msg({
	message: 'Create thread',
	comment: 'Action that opens the new thread pane for a channel or a message.',
});
export const NEW_THREAD_DESCRIPTOR = msg({
	message: 'New thread',
	comment: 'Title of the pane used to start a new thread.',
});
export const THREAD_NAME_DESCRIPTOR = msg({
	message: 'Thread name',
	comment: 'Label of the thread name input.',
});
export const PRIVATE_THREAD_DESCRIPTOR = msg({
	message: 'Private thread',
	comment: 'Label of the toggle that makes a new thread private.',
});
export const PRIVATE_THREAD_HINT_DESCRIPTOR = msg({
	message: 'Only people you invite and moderators can see this thread.',
	comment: 'Help text under the private thread toggle in the new thread pane.',
});
export const START_CONVERSATION_PLACEHOLDER_DESCRIPTOR = msg({
	message: 'Enter a message to start the conversation!',
	comment: 'Placeholder of the composer in the new thread pane.',
});
export const THREAD_NAME_REQUIRED_DESCRIPTOR = msg({
	message: 'Give the thread a name before you send.',
	comment: 'Error shown when the user sends the first message of a new thread without naming it.',
});
export const OPEN_THREAD_DESCRIPTOR = msg({
	message: 'Open thread',
	comment: 'Action that opens a thread in the side panel.',
});
export const OPEN_FULL_VIEW_DESCRIPTOR = msg({
	message: 'Open in full view',
	comment: 'Action that opens a thread as the main channel view instead of the side panel.',
});
export const JOIN_THREAD_DESCRIPTOR = msg({
	message: 'Join thread',
	comment: 'Action that adds the current user to a thread.',
});
export const LEAVE_THREAD_DESCRIPTOR = msg({
	message: 'Leave thread',
	comment: 'Action that removes the current user from a thread.',
});
export const LEAVE_PRIVATE_THREAD_TITLE_DESCRIPTOR = msg({
	message: 'Leave private thread',
	comment: 'Title of the confirmation dialog shown before leaving a private thread.',
});
export const LEAVE_PRIVATE_THREAD_CONFIRM_DESCRIPTOR = msg({
	message: "Leave {threadName}? It's private, so you can only come back if someone adds you again.",
	comment: 'Confirmation text before leaving a private thread. threadName is the thread name.',
});
export const REMOVE_FROM_THREAD_DESCRIPTOR = msg({
	message: 'Remove from thread',
	comment: 'Moderation action that removes the selected member from a thread.',
});
export const ARCHIVE_THREAD_DESCRIPTOR = msg({
	message: 'Close thread',
	comment: 'Moderator or owner action that archives a thread so it leaves the channel list.',
});
export const UNARCHIVE_THREAD_DESCRIPTOR = msg({
	message: 'Open thread again',
	comment: 'Action that unarchives an archived thread.',
});
export const LOCK_THREAD_DESCRIPTOR = msg({
	message: 'Lock thread',
	comment: 'Moderator action that stops non-moderators from sending messages in a thread.',
});
export const UNLOCK_THREAD_DESCRIPTOR = msg({
	message: 'Unlock thread',
	comment: 'Moderator action that lets everyone send messages in a locked thread again.',
});
export const EDIT_THREAD_DESCRIPTOR = msg({
	message: 'Edit thread',
	comment: 'Action that opens the thread settings.',
});
export const DELETE_THREAD_DESCRIPTOR = msg({
	message: 'Delete thread',
	comment: 'Destructive moderator action that deletes a thread and all its messages.',
});
export const DELETE_THREAD_CONFIRM_DESCRIPTOR = msg({
	message: 'Are you sure you want to delete {threadName}? This cannot be undone.',
	comment: 'Confirmation text before deleting a thread. threadName is the thread name.',
});
export const THREAD_DELETED_DESCRIPTOR = msg({
	message: 'Thread deleted',
	comment: 'Toast after a thread was deleted.',
});
export const MUTE_THREAD_DESCRIPTOR = msg({
	message: 'Mute thread',
	comment: 'Action that mutes notifications and unread badges for a thread.',
});
export const UNMUTE_THREAD_DESCRIPTOR = msg({
	message: 'Unmute thread',
	comment: 'Action that unmutes a thread.',
});
export const COPY_THREAD_ID_DESCRIPTOR = msg({
	message: 'Copy thread ID',
	comment: 'Developer mode action that copies the thread ID.',
});
export const DEBUG_THREAD_DESCRIPTOR = msg({
	message: 'Debug thread',
	comment: 'Developer-mode action that opens the thread debug modal.',
});
export const THREAD_DEBUG_DESCRIPTOR = msg({
	message: 'Thread debug',
	comment: 'Title of the developer-mode thread debug modal.',
});
export const THREAD_LINK_COPIED_DESCRIPTOR = msg({
	message: 'Thread link copied',
	comment: 'Toast after the thread link was copied.',
});
export const NOTIFICATION_DEFAULT_DESCRIPTOR = msg({
	message: 'Use channel default',
	comment: 'Thread notification option that follows the parent channel setting.',
});
export const NOTIFICATION_MENTIONS_DESCRIPTOR = msg({
	message: 'Only @mentions',
	comment: 'Thread notification option that notifies only for mentions.',
});
export const THREAD_ARCHIVED_NOTICE_DESCRIPTOR = msg({
	message: 'This thread is closed. Sending a message will open it again.',
	comment: 'Notice above the composer of an archived thread.',
});
export const THREAD_LOCKED_NOTICE_DESCRIPTOR = msg({
	message: 'This thread is locked. Only moderators can send messages.',
	comment: 'Barrier shown instead of the composer in a locked thread.',
});
export const THREAD_CLOSED_EDIT_BLOCKED_DESCRIPTOR = msg({
	message: 'This thread is closed. Reopen it to edit messages.',
	comment:
		'Tooltip on the disabled Edit message action, and error toast, when the user tries to edit a message in a closed thread.',
});
export const POST_CLOSED_EDIT_BLOCKED_DESCRIPTOR = msg({
	message: 'This post is closed. Reopen it to edit messages.',
	comment:
		'Tooltip on the disabled Edit message action, and error toast, when the user tries to edit a message in a closed forum post. A post is a topic thread in a forum channel.',
});
export const THREAD_LOCKED_EDIT_BLOCKED_DESCRIPTOR = msg({
	message: 'This thread is locked.',
	comment:
		'Tooltip on the disabled Edit message action, and error toast, when the user tries to edit a message in a thread that moderators locked.',
});
export const POST_LOCKED_EDIT_BLOCKED_DESCRIPTOR = msg({
	message: 'This post is locked.',
	comment:
		'Tooltip on the disabled Edit message action, and error toast, when the user tries to edit a message in a forum post that moderators locked. A post is a topic thread in a forum channel.',
});
export const THREAD_JOIN_NOTICE_DESCRIPTOR = msg({
	message: 'Join this thread to follow it in your channel list and get notifications.',
	comment: 'Notice above the composer when the user is not a member of the thread.',
});
export const THREAD_MEMBERS_DESCRIPTOR = msg({
	message: 'Thread members',
	comment: 'Title of the thread member list.',
});
export const NO_RECENT_MESSAGES_DESCRIPTOR = msg({
	message: 'There are no recent messages in this thread.',
	comment: 'Preview text on a thread chip when the thread has no messages yet.',
});
export const ACTIVE_THREADS_DESCRIPTOR = msg({
	message: 'Active',
	comment: 'Tab in the thread browser that lists active threads.',
});
export const ARCHIVED_THREADS_DESCRIPTOR = msg({
	message: 'Closed',
	comment: 'Tab in the thread browser that lists archived threads.',
});
export const JOINED_THREADS_DESCRIPTOR = msg({
	message: 'Joined',
	comment: 'Section header in the thread browser for threads the user joined.',
});
export const OTHER_THREADS_DESCRIPTOR = msg({
	message: 'Other active threads',
	comment: 'Section header in the thread browser for active threads the user did not join.',
});
export const ARCHIVED_PRIVATE_THREADS_DESCRIPTOR = msg({
	message: 'Closed private',
	comment:
		'Tab in the thread browser that lists closed private threads. Keep it short, it shares a row with Active and Closed.',
});
export const NO_THREADS_DESCRIPTOR = msg({
	message: 'There are no threads',
	comment: 'Empty state of the thread browser.',
});
export const NO_THREADS_HINT_DESCRIPTOR = msg({
	message: 'Stay focused on a conversation with a thread, a temporary text channel.',
	comment: 'Empty state explanation in the thread browser.',
});
export const LOAD_MORE_DESCRIPTOR = msg({
	message: 'Load more',
	comment: 'Button that loads the next page of archived threads.',
});
export const STARTED_A_THREAD_DESCRIPTOR = msg({
	message: 'started a thread',
	comment: 'Fragment of the thread created system message. Appears after the author name.',
});
export const SEE_ALL_THREADS_DESCRIPTOR = msg({
	message: 'See all threads',
	comment: 'Link in the thread created system message that opens the thread browser.',
});
export const STARTER_MESSAGE_DELETED_DESCRIPTOR = msg({
	message: 'Original message was deleted.',
	comment: 'Shown at the top of a thread when the message it was started from was deleted.',
});
export const HIDE_AFTER_INACTIVITY_DESCRIPTOR = msg({
	message: 'Hide after inactivity',
	comment: 'Label of the thread auto archive duration setting.',
});
export const HIDE_AFTER_INACTIVITY_HINT_DESCRIPTOR = msg({
	message: 'New threads will stop showing in the channel list after this period of inactivity.',
	comment: 'Help text for the default thread auto archive duration setting on a text channel.',
});
export const DEFAULT_HIDE_AFTER_INACTIVITY_DESCRIPTOR = msg({
	message: 'Default hide after inactivity',
	comment: 'Label of the default auto archive duration for new threads in a text channel.',
});
export const DEFAULT_THREAD_SLOWMODE_DESCRIPTOR = msg({
	message: 'Default thread slowmode',
	comment: 'Label of the slowmode copied onto new threads in a text channel.',
});
export const INVITABLE_DESCRIPTOR = msg({
	message: 'Allow anyone to invite',
	comment: 'Private thread setting that lets non-moderators add other members.',
});
export const ONE_DAY_DESCRIPTOR = msg({
	message: '24 hours',
	comment: 'Thread auto archive duration option.',
});
export const THREE_DAYS_DESCRIPTOR = msg({
	message: '3 days',
	comment: 'Thread auto archive duration option.',
});
export const THREAD_SETTINGS_DESCRIPTOR = msg({
	message: 'Thread settings',
	comment: 'Title of the thread settings modal.',
});
export const SLOWMODE_COOLDOWN_DESCRIPTOR = msg({
	message: 'You can start another thread in {seconds, plural, one {# second} other {# seconds}}.',
	comment: 'Cooldown notice in the new thread pane when the parent channel has slowmode. seconds is the wait time.',
});
export const THREAD_CREATE_FAILED_DESCRIPTOR = msg({
	message: 'Could not start the thread: {detail}',
	comment: 'Toast when creating a thread failed. detail is the server error message.',
});
export const THREAD_ACTION_FAILED_DESCRIPTOR = msg({
	message: 'Something went wrong: {detail}',
	comment: 'Toast when a thread action failed. detail is the server error message.',
});
export const THREAD_STARTED_BY_DESCRIPTOR = msg({
	message: 'Started by {name}',
	comment: 'Subtitle at the top of a thread. name is the display name of the member who started it.',
});
export const SEARCH_THREADS_DESCRIPTOR = msg({
	message: 'Search threads',
	comment: 'Placeholder and label of the search box at the top of the thread browser.',
});
export const NO_MATCHING_THREADS_DESCRIPTOR = msg({
	message: 'No threads match',
	comment: 'Empty state of the thread browser while searching.',
});
export const NO_MATCHING_THREADS_HINT_DESCRIPTOR = msg({
	message: 'Try a different name or check the other tab.',
	comment: 'Hint under the empty search state in the thread browser.',
});
export const THREAD_SEARCH_FAILED_DESCRIPTOR = msg({
	message: "Couldn't search threads. Try again later.",
	comment: 'Error state of the thread browser search.',
});
export const PROMOTE_THREAD_DESCRIPTOR = msg({
	message: 'Promote to channel',
	comment: 'Action that turns a thread into a regular text channel. Also the confirm button of the promotion modal.',
});
export const PROMOTE_THREAD_TITLE_DESCRIPTOR = msg({
	message: 'Promote thread to channel',
	comment: 'Title of the modal that turns a thread into a regular text channel.',
});
export const PROMOTE_THREAD_INTRO_DESCRIPTOR = msg({
	message: '{threadName} becomes a regular text channel. The conversation moves as it is, nothing is copied.',
	comment: 'Intro text at the top of the promote thread modal. {threadName} is the name of the thread.',
});
export const PROMOTE_CHANNEL_NAME_DESCRIPTOR = msg({
	message: 'Channel name',
	comment: 'Label of the channel name field in the promote thread modal.',
});
export const PROMOTE_CATEGORY_DESCRIPTOR = msg({
	message: 'Category',
	comment: 'Label of the category picker in the promote thread modal.',
});
export const PROMOTE_NO_CATEGORY_DESCRIPTOR = msg({
	message: 'No category',
	comment: 'Category picker option in the promote thread modal that places the new channel outside any category.',
});
export const PROMOTE_VISIBILITY_DESCRIPTOR = msg({
	message: 'Visibility',
	comment: 'Label of the read-only visibility row in the promote thread modal.',
});
export const PROMOTE_VISIBILITY_PUBLIC_DESCRIPTOR = msg({
	message: 'Same as {parent}',
	comment:
		'Visibility of a channel promoted from a public thread: it is visible to the same people as the parent channel. {parent} is a channel name such as #general.',
});
export const PROMOTE_VISIBILITY_PUBLIC_HINT_DESCRIPTOR = msg({
	message: 'Everyone who can see the parent channel will be able to see the new channel.',
	comment: 'Help text under the public visibility row in the promote thread modal.',
});
export const PROMOTE_VISIBILITY_PRIVATE_DESCRIPTOR = msg({
	message: 'Private',
	comment: 'Locked visibility of a channel promoted from a private thread or a private parent channel.',
});
export const PROMOTE_VISIBILITY_PRIVATE_HINT_DESCRIPTOR = msg({
	message: 'Only current thread members and moderators will be able to see the new channel.',
	comment: 'Help text under the locked private visibility row in the promote thread modal.',
});
export const PROMOTE_VISIBILITY_CATEGORY_DESCRIPTOR = msg({
	message: 'Same as {category}',
	comment:
		'Visibility of a channel promoted from a public thread into a category narrower than the parent channel: it follows the selected category. {category} is a category name such as Staff.',
});
export const PROMOTE_VISIBILITY_CATEGORY_HINT_DESCRIPTOR = msg({
	message:
		'Only members who can see the {category} category will be able to see the new channel; everyone else will lose access.',
	comment:
		'Help text under the category visibility row in the promote thread modal. {category} is a category name such as Staff.',
});
export const PROMOTE_NAME_SUGGESTIONS_DESCRIPTOR = msg({
	message: 'That name is already taken. Try one of these:',
	comment:
		'Label above the clickable name suggestions shown in the promote thread modal after the server rejects the chosen channel name.',
});
export const PROMOTE_NAME_SUGGESTION_USE_DESCRIPTOR = msg({
	message: 'Use {name}',
	comment:
		'Accessible label of a clickable name suggestion pill in the promote thread modal. {name} is the suggested channel name.',
});
export const PROMOTE_SUMMARY_TITLE_DESCRIPTOR = msg({
	message: 'What carries over',
	comment: 'Heading of the list explaining what moves into the promoted channel.',
});
export const PROMOTE_SUMMARY_HISTORY_DESCRIPTOR = msg({
	message: 'All messages, attachments, reactions and pins',
	comment: 'Item in the promote thread modal summary.',
});
export const PROMOTE_SUMMARY_READ_STATE_DESCRIPTOR = msg({
	message: "Everyone's unread position and mentions",
	comment: 'Item in the promote thread modal summary.',
});
export const PROMOTE_SUMMARY_NOTIFICATIONS_DESCRIPTOR = msg({
	message: "Members' notification and mute settings",
	comment: 'Item in the promote thread modal summary.',
});
export const PROMOTE_SUMMARY_THREADS_DESCRIPTOR = msg({
	message: 'New threads can be started from any message',
	comment: 'Item in the promote thread modal summary.',
});
export const PROMOTE_SUMMARY_PARENT_DESCRIPTOR = msg({
	message: 'The original message stays in {parent} with a link to the new channel',
	comment: 'Item in the promote thread modal summary. {parent} is a channel name such as #general.',
});
export const PROMOTE_IRREVERSIBLE_DESCRIPTOR = msg({
	message: 'A promoted channel cannot be turned back into a thread.',
	comment: 'Warning at the bottom of the promote thread modal.',
});
export const THREAD_PROMOTED_TOAST_DESCRIPTOR = msg({
	message: '{threadName} is now a channel',
	comment: 'Toast shown when a thread you are viewing was promoted to a channel. {threadName} is the name.',
});
export const THREAD_VIEW_REMOVED_TOAST_DESCRIPTOR = msg({
	message: 'This thread is no longer available.',
	comment: 'Toast shown when a thread you were viewing was moved somewhere you do not have access to.',
});
export const PROMOTED_TO_CHANNEL_DESCRIPTOR = msg({
	message: 'Promoted to {channel}',
	comment: 'Label of the link on a parent message whose thread became a channel. {channel} is a name such as #ideas.',
});
export const OPEN_PROMOTED_CHANNEL_DESCRIPTOR = msg({
	message: 'Open {channel}',
	comment: 'Accessible label of the link to a channel promoted from a thread. {channel} is a name such as #ideas.',
});
export const PROMOTED_FROM_DESCRIPTOR = msg({
	message: 'Promoted from {parent}',
	comment: 'Origin banner of a channel that used to be a thread. {parent} is a channel name such as #general.',
});
export const PROMOTED_FROM_THREAD_DESCRIPTOR = msg({
	message: 'Promoted from a thread',
	comment: 'Origin banner of a channel that used to be a thread, when the original channel is not available.',
});
export const PROMOTED_FROM_THREAD_NAME_DESCRIPTOR = msg({
	message: 'Originally the thread {threadName}',
	comment: 'Detail line in the origin banner of a promoted channel. {threadName} is the former thread name.',
});
export const PROMOTED_ON_DESCRIPTOR = msg({
	message: 'Promoted on {date}',
	comment: 'Detail line in the origin banner of a promoted channel. {date} is a formatted date.',
});
export const PROMOTED_FROM_CRUMB_DESCRIPTOR = msg({
	message: 'from {parent}',
	comment: 'Compact origin chip in the header of a promoted channel. {parent} is a channel name such as #general.',
});
export const PROMOTION_LINEAGE_DESCRIPTOR = msg({
	message: 'Channel lineage',
	comment: 'Accessible label of the breadcrumb listing the channels a promoted channel came from.',
});
export const VIEW_ORIGINAL_MESSAGE_DESCRIPTOR = msg({
	message: 'View original message',
	comment: 'Button in the origin banner of a promoted channel that jumps to the message that started the thread.',
});
export const OPEN_PARENT_CHANNEL_DESCRIPTOR = msg({
	message: 'Open {parent}',
	comment: 'Button in the origin banner of a promoted channel. {parent} is a channel name such as #general.',
});
