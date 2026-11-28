// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import {getScrollAnchor} from '@app/features/channel/utils/ScrollAnchorRegistry';
import {isolateBidi} from '@app/features/i18n/utils/BidiIsolate';
import Navigation from '@app/features/navigation/state/Navigation';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import {
	THREAD_PROMOTED_TOAST_DESCRIPTOR,
	THREAD_VIEW_REMOVED_TOAST_DESCRIPTOR,
} from '@app/features/threads/utils/ThreadMessageDescriptors';
import {type PromotionViewCapture, resolvePromotionRedirect} from '@app/features/threads/utils/ThreadPromotionUtils';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {i18n} from '@lingui/core';

/**
 * Captures what the viewer is looking at before a promotion mutates any store, so the transition can keep their
 * place (route, scroll anchor) once the thread has become a channel.
 */
export function capture(threadId: string): PromotionViewCapture {
	const panelOpen = Navigation.threadId === threadId && Navigation.channelId != null;
	const fullView = Navigation.channelId === threadId;
	return {
		threadId,
		panelOpen,
		fullView,
		guildId: Navigation.guildId,
		parentChannelId: Navigation.channelId,
		anchorMessageId: panelOpen || fullView ? getScrollAnchor(threadId) : null,
	};
}

/**
 * Moves an open thread side panel to the promoted channel (replacing the dead `/threads/:id` route so Back does not
 * return to it). Drafts and the cached timeline are keyed by the unchanged id, so they carry over by themselves.
 */
export function apply(
	view: PromotionViewCapture,
	payload: {readonly channel_id: string; readonly guild_id: string},
	{threadName, notify = true}: {threadName?: string | null; notify?: boolean} = {},
): void {
	const redirect = resolvePromotionRedirect(view, payload);
	if (redirect) {
		RouterUtils.replaceWith(
			redirect.messageId
				? Routes.channelMessage(redirect.guildId, redirect.channelId, redirect.messageId)
				: Routes.guildChannel(redirect.guildId, redirect.channelId),
		);
	}
	if (notify && (view.panelOpen || view.fullView) && threadName) {
		ToastCommands.success(i18n._(THREAD_PROMOTED_TOAST_DESCRIPTOR, {threadName: isolateBidi(threadName)}));
	}
}

/** Closes a thread view the viewer lost access to, without revealing where the thread went. */
export function closeRemovedThreadView(view: PromotionViewCapture): void {
	if (!view.panelOpen && !view.fullView) return;
	if (view.panelOpen && !view.fullView && view.guildId && view.parentChannelId) {
		RouterUtils.replaceWith(Routes.guildChannel(view.guildId, view.parentChannelId));
	}
	ToastCommands.createToast({type: 'info', children: i18n._(THREAD_VIEW_REMOVED_TOAST_DESCRIPTOR)});
}
