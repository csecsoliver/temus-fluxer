// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Lets non-React code ask a mounted message list which message it is anchored on. A provider returns `null` when the
 * list is pinned to the live edge, so callers do not force a jump into history for a reader who is caught up.
 */
export type ScrollAnchorProvider = () => string | null;

const providers = new Map<string, Array<ScrollAnchorProvider>>();

export function registerScrollAnchor(channelId: string, provider: ScrollAnchorProvider): () => void {
	const list = providers.get(channelId) ?? [];
	providers.set(channelId, [...list, provider]);
	return () => {
		const current = providers.get(channelId);
		if (!current) return;
		const next = current.filter((entry) => entry !== provider);
		if (next.length === 0) providers.delete(channelId);
		else providers.set(channelId, next);
	};
}

export function getScrollAnchor(channelId: string): string | null {
	const list = providers.get(channelId);
	if (!list || list.length === 0) return null;
	try {
		return list[list.length - 1]() ?? null;
	} catch {
		return null;
	}
}
