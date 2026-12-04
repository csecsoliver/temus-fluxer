// SPDX-License-Identifier: AGPL-3.0-or-later
// Run from fluxer_app with node --experimental-test-module-mocks --import tsx --test src/features/typing/rolling/RollingTypingText.test.ts

import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import type {Channel} from '@app/features/channel/models/Channel';
import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import type {User} from '@app/features/user/models/User';
import type {I18n, MessageDescriptor} from '@lingui/core';
import {autorun} from 'mobx';
import {renderToStaticMarkup} from 'react-dom/server';

test('a single typist’s custom text updates, falls back, and expires with their entry', async (t) => {
	const alice = {id: 'alice', username: 'Alice'} as User;
	const bob = {id: 'bob', username: 'Bob'} as User;
	const channel = {id: 'channel'} as Channel;
	t.mock.module('@app/features/auth/state/Authentication', {exports: {default: {currentUserId: 'viewer'}}});
	t.mock.module('@app/features/devtools/state/DeveloperOptions', {exports: {default: {showMyselfTyping: false}}});
	t.mock.module('@app/features/member/state/GuildMembers', {exports: {default: {getMember: () => undefined}}});
	t.mock.module('@app/features/relationship/state/Relationships', {exports: {default: {isBlocked: () => false}}});
	t.mock.module('@app/features/user/state/Users', {exports: {default: {getUser: () => alice}}});
	t.mock.module('@app/features/user/utils/NicknameUtils', {exports: {getNickname: (user: User) => user.username}});
	t.mock.module('@lingui/core/macro', {exports: {msg: (descriptor: MessageDescriptor) => descriptor}});
	t.mock.module('@lingui/react/macro', {exports: {Trans: () => null}});
	const cssHook = registerHooks({
		load(url, context, nextLoad) {
			if (url.endsWith('.module.css')) {
				return {format: 'module', source: 'export default {};', shortCircuit: true};
			}
			return nextLoad(url, context);
		},
	});
	t.after(() => cssHook.deregister());
	t.mock.timers.enable({apis: ['setTimeout']});
	const {handleTypingStart} = await import('@app/features/messaging/events/TypingStart');
	const {default: store} = await import('@app/features/typing/rolling/RollingTypingStore');
	const {getRollingTypingAnnouncement, getRollingTypingText} = await import(
		'@app/features/typing/rolling/RollingTypingText'
	);
	const {TYPING_ROLLING_EXPIRY_MS} = await import('@app/features/typing/rolling/TypingSendThrottle');
	const i18n = {
		_: ({message}: MessageDescriptor, values: Record<string, string>) =>
			message?.replace(/\{(\w+)\}/g, (_, key: string) => values[key]),
	} as I18n;
	const summarize = (users: ReadonlyArray<User>) => getRollingTypingAnnouncement(i18n, users, channel);
	const typingStart = (customText?: string) =>
		handleTypingStart(
			{channel_id: channel.id, user_id: alice.id, timestamp: 0, custom_text: customText},
			{} as GatewayHandlerContext,
		);
	typingStart('is writing <b>quickly</b>');
	const announcements: Array<string> = [];
	const dispose = autorun(() =>
		announcements.push(summarize(store.getTypingUserIds(channel.id).length ? [alice] : [])),
	);
	t.after(() => {
		dispose();
		store.reset();
	});
	assert.match(
		renderToStaticMarkup(getRollingTypingText(i18n, [alice], channel, true)),
		/Alice<\/span> .*is writing &lt;b&gt;quickly&lt;\/b&gt;/,
	);
	assert.equal(summarize([alice, bob]), 'Alice and Bob are typing...');
	typingStart('is taking notes…');
	typingStart();
	typingStart('contains\na line break');
	t.mock.timers.tick(TYPING_ROLLING_EXPIRY_MS);
	assert.deepEqual(announcements, [
		'Alice is writing <b>quickly</b>',
		'Alice is taking notes…',
		'Alice is typing...',
		'',
	]);
});
