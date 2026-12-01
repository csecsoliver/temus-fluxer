// SPDX-License-Identifier: AGPL-3.0-or-later
// Run from fluxer_app with node --experimental-test-module-mocks --import tsx --test src/features/presence/state/BluePresence.test.ts

import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {mock, test} from 'node:test';
import type {AccountPresenceIntent} from '@app/features/auth/state/AccountStorageContract';
import type {Channel} from '@app/features/channel/models/Channel';
import {shouldShowAccountNotification} from '@app/features/notification/utils/AccountNotificationGate';
import {type StatusType, StatusTypes} from '@fluxer/constants/src/StatusConstants';
import type {I18n, MessageDescriptor} from '@lingui/core';
import {createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const translate = ({message}: MessageDescriptor, values: Record<string, string> = {}) =>
	message?.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');
const i18n = {_: translate} as I18n;
registerHooks({
	load(url, context, nextLoad) {
		if (url.endsWith('.module.css')) {
			return {format: 'module', source: 'export default {};', shortCircuit: true};
		}
		return nextLoad(url, context);
	},
});
mock.module('@lingui/core/macro', {
	exports: {msg: (descriptor: MessageDescriptor) => descriptor},
});

function blueIntent(): AccountPresenceIntent {
	return {
		status: StatusTypes.BLUE,
		statusResetsAt: null,
		statusResetsTo: null,
		customStatus: null,
		capturedAt: Date.now(),
	};
}

test('Blue uses its own localized status descriptor', async () => {
	const {getStatusTypeLabel} = await import('@app/features/app/constants/AppConstants');
	assert.equal(getStatusTypeLabel(i18n, StatusTypes.BLUE), 'Blue');
	assert.equal(getStatusTypeLabel(i18n, StatusTypes.ONLINE), 'Online');
});

test('the status pickers list Blue after Online and select both without expiry options', async () => {
	const {hasStatusExpiryOptions, STATUS_PICKER_ORDER} = await import('@app/features/app/constants/AppConstants');
	assert.deepEqual(STATUS_PICKER_ORDER, ['online', 'blue', 'idle', 'dnd', 'invisible']);
	assert.deepEqual(STATUS_PICKER_ORDER.filter(hasStatusExpiryOptions), ['idle', 'dnd', 'invisible']);
});

test('Blue auto-idles and resumes from settings and restored account presence', async (t) => {
	let idleSince = 0;
	let hydrated = true;
	t.mock.module('@app/features/app/state/Initialization', {exports: {default: {isStale: false}}});
	t.mock.module('@app/features/ui/state/MobileLayout', {exports: {default: {isMobileLayout: () => false}}});
	t.mock.module('@app/features/ui/state/Idle', {
		exports: {
			default: {getIdleSince: () => idleSince, setAfkTimeoutMs: () => {}, isAfk: () => false, isIdle: () => false},
		},
	});
	t.mock.module('@app/features/expressions/utils/UnicodeEmojis', {exports: {default: {}}});

	const {default: LocalPresence, setLocalPresenceUserSettings} = await import(
		'@app/features/presence/state/LocalPresence'
	);
	setLocalPresenceUserSettings({
		status: StatusTypes.BLUE,
		isHydrated: () => hydrated,
		markSessionChanging: () => {},
		getAfkTimeout: () => 600,
		getCustomStatus: () => null,
		getStatusResetsAt: () => null,
		getStatusResetsTo: () => null,
	});

	for (const source of ['settings', 'restored intent']) {
		if (source === 'restored intent') {
			hydrated = false;
			LocalPresence.restoreIntent(blueIntent());
		}
		idleSince = 0;
		LocalPresence.updatePresence();
		assert.equal(LocalPresence.getGatewayPresence()?.status, StatusTypes.BLUE, source);
		idleSince = 1;
		LocalPresence.updatePresence();
		assert.equal(LocalPresence.getGatewayPresence()?.status, StatusTypes.IDLE, source);
		idleSince = 0;
		LocalPresence.updatePresence();
		assert.equal(LocalPresence.getGatewayPresence()?.status, StatusTypes.BLUE, source);
	}
});

test('temporary statuses expire back to Blue and explicit fallbacks still apply', async (t) => {
	const update = mock.fn(async (_settings: {status: StatusType; statusResetsTo: StatusType | null}) => {});
	const settings = {
		status: StatusTypes.BLUE as StatusType,
		statusResetsAt: null as string | null,
		statusResetsTo: null as StatusType | null,
	};
	t.mock.module('@app/features/auth/state/Accounts', {exports: {default: {currentUserId: null}}});
	t.mock.module('@app/features/platform/utils/AppLogger', {exports: {Logger: class {}}});
	t.mock.module('@app/features/user/commands/UserSettingsCommands', {exports: {update}});
	t.mock.module('@app/features/user/state/UserSettings', {exports: {default: settings}});

	const {default: StatusExpiry} = await import('@app/features/user/state/StatusExpiry');
	StatusExpiry.setActiveStatusExpiry({status: StatusTypes.DND, durationMs: 1000});
	assert.equal(update.mock.calls[0].arguments[0].statusResetsTo, StatusTypes.BLUE);

	settings.status = StatusTypes.DND;
	settings.statusResetsAt = new Date(Date.now() - 1000).toISOString();
	settings.statusResetsTo = StatusTypes.BLUE;
	StatusExpiry.setActiveStatusExpiry({status: StatusTypes.IDLE, durationMs: 1000});
	assert.equal(update.mock.calls[1].arguments[0].statusResetsTo, StatusTypes.BLUE);
	StatusExpiry.setActiveStatusExpiry({status: StatusTypes.IDLE, durationMs: 1000, fallbackStatus: StatusTypes.ONLINE});
	assert.equal(update.mock.calls[2].arguments[0].statusResetsTo, StatusTypes.ONLINE);
	StatusExpiry.handleActiveUserChange('account');
	assert.deepEqual(update.mock.calls[3].arguments[0], {
		status: StatusTypes.BLUE,
		statusResetsAt: null,
		statusResetsTo: null,
	});
});

test('Blue allows account notifications, including after a temporary DND status expires', () => {
	const now = Date.now();
	const intent = blueIntent();
	const input = {
		accountKey: 'background',
		currentAccountKey: 'active',
		account: {isValid: true, presenceIntent: intent},
		streamerModeBlocksNotifications: false,
		alreadyNotified: false,
		preferences: null,
		now,
	};
	assert.equal(shouldShowAccountNotification(input), true);

	intent.status = StatusTypes.DND;
	intent.statusResetsTo = StatusTypes.BLUE;
	intent.statusResetsAt = new Date(now + 1000).toISOString();
	assert.equal(shouldShowAccountNotification(input), false);
	assert.equal(shouldShowAccountNotification({...input, now: now + 1000}), true);
});

test('member-sidebar rows retain Blue and mobile presence when read from the boot snapshot', async (t) => {
	t.mock.module('@app/features/auth/state/Authentication', {exports: {default: {}}});
	t.mock.module('@app/features/channel/state/Channels', {exports: {default: {getChannel: () => null}}});
	t.mock.module('@app/features/gateway/transport/GatewaySessionPool', {exports: {default: {}}});
	t.mock.module('@app/features/guild/state/Guilds', {exports: {default: {getGuild: () => ({})}}});
	t.mock.module('@app/features/member/models/GuildMember', {exports: {GuildMember: class {}}});
	t.mock.module('@app/features/member/state/GuildMembers', {exports: {default: {hydrateIfMissing: () => {}}}});
	t.mock.module('@app/features/platform/utils/AppLogger', {exports: {Logger: class {}}});
	t.mock.module('@app/features/expressions/utils/UnicodeEmojis', {exports: {default: {}}});

	const {default: MemberSidebar} = await import('@app/features/member/state/MemberSidebar');
	MemberSidebar.seedFromBootState([
		{
			guildId: 'guild',
			channelId: 'channel',
			listId: 'channel',
			groups: [{id: 'online', count: 1}],
			rows: [
				[0, {type: 'group', group: {id: 'online', count: 1}}],
				[
					1,
					{
						type: 'member',
						member: {
							user: {
								id: 'user',
								username: 'Tester',
								discriminator: '0000',
								global_name: null,
								avatar: null,
								avatar_color: null,
								flags: 0,
							},
							roles: [],
							joined_at: '2026-01-01T00:00:00.000Z',
						},
						presence: {status: StatusTypes.BLUE, mobile: true},
					},
				],
			],
			memberCount: 1,
			onlineCount: 1,
		},
	]);
	assert.equal(MemberSidebar.getPresence('guild', 'channel', 'user'), StatusTypes.BLUE);
	assert.equal(MemberSidebar.isMobile('guild', 'channel', 'user'), true);
});

test('Blue avatars use the Blue fill and the Online geometry on mobile', async (t) => {
	t.mock.module('@lingui/react/macro', {exports: {useLingui: () => ({i18n})}});
	t.mock.module('@app/features/accessibility/state/Accessibility', {exports: {default: {useReducedMotion: false}}});
	t.mock.module('@app/features/boot_state/BootViewport', {exports: {wasShownBeforeRestart: () => false}});
	t.mock.module('@app/features/messaging/hooks/useImageRecovery', {
		exports: {useImageRecovery: () => ({failed: false})},
	});
	t.mock.module('@app/features/messaging/utils/ImageCacheUtils', {exports: {hasImage: () => false}});
	t.mock.module('@app/features/ui/tooltip/Tooltip', {
		exports: {Tooltip: ({children}: {children: ReactNode}) => children},
	});

	const {BaseAvatar} = await import('@app/features/ui/components/BaseAvatar');
	const avatar = {size: 40, avatarUrl: '', status: StatusTypes.BLUE, disableStatusTooltip: true};
	const desktop = renderToStaticMarkup(createElement(BaseAvatar, avatar));
	assert.match(desktop, /fill="var\(--status-blue\)" mask="url\(#flx-mask-presence-blue\)"/);
	assert.match(desktop, /aria-label="Blue status"/);
	const mobile = renderToStaticMarkup(createElement(BaseAvatar, {...avatar, isMobileStatus: true}));
	assert.match(mobile, /fill="var\(--status-blue\)" mask="url\(#flx-mask-presence-online-mobile-40\)"/);
});

test('group DM avatars give Blue the same priority as Online', async (t) => {
	t.mock.module('@lingui/react/macro', {exports: {useLingui: () => ({i18n})}});
	t.mock.module('@phosphor-icons/react', {exports: {UsersIcon: () => null}});
	t.mock.module('@app/app/I18n', {exports: {default: i18n}});
	t.mock.module('@app/features/ui/tooltip/Tooltip', {
		exports: {Tooltip: ({children}: {children: ReactNode}) => children},
	});
	const statuses = new Map([
		['online', StatusTypes.ONLINE],
		['blue', StatusTypes.BLUE],
		['idle', StatusTypes.IDLE],
	]);
	t.mock.module('@app/features/presence/state/Presence', {
		exports: {default: {getStatus: (id: string) => statuses.get(id) ?? StatusTypes.OFFLINE}},
	});
	t.mock.module('@app/features/presence/state/TransientPresence', {
		exports: {default: {getStatus: () => StatusTypes.OFFLINE}},
	});
	t.mock.module('@app/features/user/state/Users', {exports: {default: {}}});
	t.mock.module('@app/features/user/utils/AvatarUtils', {exports: {getChannelIconURL: () => 'icon.png'}});
	const {GroupDMAvatar} = await import('@app/features/app/components/shared/GroupDMAvatar');
	const render = (recipientIds: Array<string>) => {
		const channel: Pick<Channel, 'id' | 'recipientIds'> = {id: '12345', recipientIds};
		return renderToStaticMarkup(createElement(GroupDMAvatar, {channel: channel as Channel, size: 40}));
	};
	assert.match(render(['idle', 'blue']), /fill="var\(--status-blue\)"/);
	assert.match(render(['blue', 'online']), /fill="var\(--status-blue\)"/);
	assert.match(render(['online', 'blue']), /fill="var\(--status-online\)"/);
});
