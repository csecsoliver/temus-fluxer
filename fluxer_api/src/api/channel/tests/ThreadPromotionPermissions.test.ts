// SPDX-License-Identifier: AGPL-3.0-or-later

import {createGuildID, createRoleID, createUserID, type RoleID, type UserID} from '@app/api/BrandedTypes';
import {
	planThreadPromotionPermissions,
	promotionChannelPermissions,
} from '@app/api/channel/services/thread/ThreadPromotionPermissions';
import type {PermissionOverwrite} from '@app/api/database/types/ChannelTypes';
import {ChannelOverwriteTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {ThreadPermissionFlags} from '@fluxer/constants/src/ThreadPermissionUtils';
import {ThreadPromotionOverwriteLimitError} from '@fluxer/errors/src/domains/channel/ThreadPromotionOverwriteLimitError';
import {ThreadPromotionVisibilityConflictError} from '@fluxer/errors/src/domains/channel/ThreadPromotionVisibilityConflictError';
import {describe, expect, it} from 'vitest';

const guildId = createGuildID(10n);
const everyone = createRoleID(10n);
const restricted = createRoleID(12n);
const moderator = createRoleID(13n);
const admin = createRoleID(14n);
const ownerId = createUserID(20n);
const joined = createUserID(21n);
const lost = createUserID(22n);
const nonmember = createUserID(23n);
const mod = createUserID(24n);
const timedOut = createUserID(25n);
const administrator = createUserID(26n);
const view = Permissions.VIEW_CHANNEL;
const history = Permissions.READ_MESSAGE_HISTORY;
const now = new Date();

function member(userId: UserID, roleIds: Array<RoleID> = [], communicationDisabledUntil: Date | null = null) {
	return {userId, roleIds: new Set(roleIds), communicationDisabledUntil};
}

const roles = new Map([
	[everyone, view | history],
	[restricted, 0n],
	[moderator, ThreadPermissionFlags.MANAGE_THREADS],
	[admin, Permissions.ADMINISTRATOR],
]);
const parent = new Map<RoleID | UserID, PermissionOverwrite>([
	[restricted, {type: ChannelOverwriteTypes.ROLE, allow_: 0n, deny_: view}],
	[joined, {type: ChannelOverwriteTypes.MEMBER, allow_: Permissions.SEND_MESSAGES, deny_: history}],
]);

function plan(extra: Partial<Parameters<typeof planThreadPromotionPermissions>[0]> = {}) {
	return planThreadPromotionPermissions({
		guildId,
		ownerId,
		actorId: ownerId,
		isPrivate: true,
		parent,
		category: null,
		roles,
		now,
		joined: new Set([joined, lost]),
		members: [
			member(ownerId),
			member(joined),
			member(lost, [restricted]),
			member(nonmember),
			member(mod, [moderator]),
			member(timedOut, [moderator], new Date(now.getTime() + 10_000)),
			member(administrator, [admin]),
		],
		...extra,
	});
}

describe('promotion permission planning', () => {
	it('grants explicit access only to eligible users and retains their parent history restriction', () => {
		const {overwrites, eligibleMembers} = plan();
		expect(eligibleMembers).toEqual(new Set([ownerId, joined, mod, administrator]));
		expect(overwrites.get(everyone)?.deny_).toBe(view | history);
		expect(overwrites.get(joined)?.allow_).toBe(view | Permissions.SEND_MESSAGES);
		expect(overwrites.get(mod)?.allow_).toBe(view | history);
		expect(overwrites.has(ownerId)).toBe(false);
		expect(overwrites.has(administrator)).toBe(false);
		expect(overwrites.has(lost)).toBe(false);
		expect(overwrites.has(timedOut)).toBe(false);
		expect(
			promotionChannelPermissions(view | history, everyone, member(nonmember), overwrites) & (view | history),
		).toBe(0n);
	});

	it('removes category visibility grants for private threads and preserves other overwrite bits', () => {
		const category = new Map<RoleID | UserID, PermissionOverwrite>([
			[restricted, {type: ChannelOverwriteTypes.ROLE, allow_: view | Permissions.SEND_MESSAGES, deny_: 0n}],
		]);
		const {overwrites} = plan({category});
		expect(overwrites.get(restricted)?.allow_).toBe(Permissions.SEND_MESSAGES);
		expect(overwrites.get(joined)?.allow_).toBe(view);
	});

	it('intersects private thread visibility and history with explicit destination category overwrites', () => {
		const category = new Map<RoleID | UserID, PermissionOverwrite>([
			[everyone, {type: ChannelOverwriteTypes.ROLE, allow_: 0n, deny_: history}],
			[mod, {type: ChannelOverwriteTypes.MEMBER, allow_: 0n, deny_: view}],
		]);
		const {overwrites, eligibleMembers} = plan({category});
		expect(eligibleMembers.has(mod)).toBe(false);
		expect(overwrites.has(mod)).toBe(false);
		expect(overwrites.get(joined)?.allow_).toBe(view);
		expect(() => plan({category, actorId: mod})).toThrow(ThreadPromotionVisibilityConflictError);
	});

	it('rejects escalation from category overwrites and a category that would exclude the promoter', () => {
		expect(() => plan({isPrivate: false, category: new Map()})).toThrow(ThreadPromotionVisibilityConflictError);
		const category = new Map(parent);
		category.set(everyone, {type: ChannelOverwriteTypes.ROLE, deny_: view, allow_: 0n});
		expect(() => plan({isPrivate: false, category, actorId: joined})).toThrow(ThreadPromotionVisibilityConflictError);
		expect(plan({isPrivate: false, category}).overwrites).toEqual(category);
	});

	it('rejects a private allowlist above 10,000 overwrites', () => {
		const members = Array.from({length: 10_000}, (_, index) => member(createUserID(BigInt(index + 100))));
		expect(() =>
			plan({members: [member(ownerId), ...members], joined: new Set(members.map(({userId}) => userId))}),
		).toThrow(ThreadPromotionOverwriteLimitError);
	});
});
