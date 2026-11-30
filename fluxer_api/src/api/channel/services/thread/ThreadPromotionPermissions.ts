// SPDX-License-Identifier: AGPL-3.0-or-later

import {type GuildID, guildIdToRoleId, type RoleID, type UserID} from '@app/api/BrandedTypes';
import type {PermissionOverwrite} from '@app/api/database/types/ChannelTypes';
import {ChannelOverwriteTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {isThreadModerator, THREAD_AWARE_ALL_PERMISSIONS} from '@fluxer/constants/src/ThreadPermissionUtils';
import {ThreadPromotionOverwriteLimitError} from '@fluxer/errors/src/domains/channel/ThreadPromotionOverwriteLimitError';
import {ThreadPromotionVisibilityConflictError} from '@fluxer/errors/src/domains/channel/ThreadPromotionVisibilityConflictError';

type Overwrites = ReadonlyMap<RoleID | UserID, PermissionOverwrite>;

interface Member {
	userId: UserID;
	roleIds: ReadonlySet<RoleID>;
	communicationDisabledUntil: Date | null;
}

const ACCESS = Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY;
const OVERWRITE_LIMIT = 10_000;

function apply(permissions: bigint, overwrite?: PermissionOverwrite): bigint {
	return (permissions & ~(overwrite?.deny_ ?? 0n)) | (overwrite?.allow_ ?? 0n);
}

export function promotionChannelPermissions(
	base: bigint,
	everyoneId: RoleID,
	member: Pick<Member, 'userId' | 'roleIds'> | null,
	overwrites: Overwrites,
): bigint {
	if ((base & Permissions.ADMINISTRATOR) !== 0n) return THREAD_AWARE_ALL_PERMISSIONS;
	let permissions = apply(base, overwrites.get(everyoneId));
	if (member === null) return permissions;
	let allow = 0n;
	let deny = 0n;
	for (const roleId of member.roleIds) {
		if (roleId === everyoneId) continue;
		const overwrite = overwrites.get(roleId);
		if (overwrite?.type !== ChannelOverwriteTypes.ROLE) continue;
		allow |= overwrite.allow_ ?? 0n;
		deny |= overwrite.deny_ ?? 0n;
	}
	permissions = (permissions & ~deny) | allow;
	const userOverwrite = overwrites.get(member.userId);
	return apply(permissions, userOverwrite?.type === ChannelOverwriteTypes.MEMBER ? userOverwrite : undefined);
}

export function planThreadPromotionPermissions(params: {
	guildId: GuildID;
	ownerId: UserID;
	actorId: UserID;
	isPrivate: boolean;
	parent: Overwrites;
	category: Overwrites | null;
	members: ReadonlyArray<Member>;
	roles: ReadonlyMap<RoleID, bigint>;
	joined: ReadonlySet<UserID>;
	now: Date;
}): {overwrites: Map<RoleID | UserID, PermissionOverwrite>; eligibleMembers: Set<UserID>} {
	const everyoneId = guildIdToRoleId(params.guildId);
	const everyone = params.roles.get(everyoneId) ?? 0n;
	const destination = params.category ?? params.parent;
	const overwrites = new Map(destination);
	const eligibleMembers = new Set<UserID>();
	if (params.isPrivate) {
		for (const [id, overwrite] of destination) {
			const allow = (overwrite.allow_ ?? 0n) & ~ACCESS;
			const deny = (overwrite.deny_ ?? 0n) & ~ACCESS;
			if (allow || deny) overwrites.set(id, {type: overwrite.type, allow_: allow, deny_: deny});
			else overwrites.delete(id);
		}
		const everyoneOverwrite = overwrites.get(everyoneId);
		overwrites.set(everyoneId, {
			type: ChannelOverwriteTypes.ROLE,
			allow_: everyoneOverwrite?.allow_ ?? 0n,
			deny_: (everyoneOverwrite?.deny_ ?? 0n) | ACCESS,
		});
	} else if (params.category !== null) {
		const source = promotionChannelPermissions(everyone, everyoneId, null, params.parent);
		const target = promotionChannelPermissions(everyone, everyoneId, null, destination);
		assertNoEscalation(source, target);
	}
	for (const member of params.members) {
		const {userId, roleIds, communicationDisabledUntil} = member;
		const isOwner = userId === params.ownerId;
		let base = isOwner ? THREAD_AWARE_ALL_PERMISSIONS : everyone;
		for (const role of roleIds) base |= params.roles.get(role) ?? 0n;
		const bypass = isOwner || (base & Permissions.ADMINISTRATOR) !== 0n;
		const source = promotionChannelPermissions(base, everyoneId, member, params.parent);
		if (params.isPrivate) {
			const moderator = isThreadModerator(source, {
				isOwner,
				timedOut: communicationDisabledUntil !== null && communicationDisabledUntil > params.now,
			});
			if ((source & Permissions.VIEW_CHANNEL) === 0n || (!params.joined.has(userId) && !moderator)) continue;
			const categoryAccess =
				params.category === null
					? ACCESS
					: promotionChannelPermissions(base, everyoneId, member, params.category) & ACCESS;
			if ((categoryAccess & Permissions.VIEW_CHANNEL) === 0n) continue;
			const grantedAccess = source & categoryAccess & ACCESS;
			if (!bypass) {
				const existing = overwrites.get(userId);
				overwrites.set(userId, {
					type: ChannelOverwriteTypes.MEMBER,
					allow_: (existing?.allow_ ?? 0n) | grantedAccess,
					deny_: existing?.deny_ ?? 0n,
				});
			}
			eligibleMembers.add(userId);
		} else {
			const target = promotionChannelPermissions(base, everyoneId, member, destination);
			assertNoEscalation(source, target);
			if ((target & Permissions.VIEW_CHANNEL) !== 0n) eligibleMembers.add(userId);
		}
	}
	if (!eligibleMembers.has(params.actorId)) throw new ThreadPromotionVisibilityConflictError();
	if (overwrites.size > OVERWRITE_LIMIT) throw new ThreadPromotionOverwriteLimitError(OVERWRITE_LIMIT);
	return {overwrites, eligibleMembers};
}

function assertNoEscalation(source: bigint, target: bigint): void {
	if ((target & Permissions.VIEW_CHANNEL) !== 0n && (target & ACCESS & ~source) !== 0n) {
		throw new ThreadPromotionVisibilityConflictError();
	}
}
