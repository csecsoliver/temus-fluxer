// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GuildID, UserID} from '@app/api/BrandedTypes';
import {deleteOneOrMany, executeConditional, fetchMany, fetchOne} from '@app/api/database/CassandraQueryExecution';
import {Db, nextVersion} from '@app/api/database/CassandraTypes';
import {buildPatchFromData, executeVersionedUpdate} from '@app/api/database/CassandraVersionedUpdate';
import type {UserGuildSettingsRow, UserSettingsRow} from '@app/api/database/types/UserTypes';
import {USER_GUILD_SETTINGS_COLUMNS, USER_SETTINGS_COLUMNS} from '@app/api/database/types/UserTypes';
import {Logger} from '@app/api/Logger';
import {UserGuildSettings} from '@app/api/models/UserGuildSettings';
import {UserSettings} from '@app/api/models/UserSettings';
import {UserGuildSettings as UserGuildSettingsTable, UserSettings as UserSettingsTable} from '@app/api/Tables';
import {ServiceUnavailableError} from '@fluxer/errors/src/domains/core/ServiceUnavailableError';

const FETCH_USER_SETTINGS_CQL = UserSettingsTable.selectCql({
	where: UserSettingsTable.where.eq('user_id'),
	limit: 1,
});
const FETCH_USER_GUILD_SETTINGS_CQL = UserGuildSettingsTable.selectCql({
	where: [UserGuildSettingsTable.where.eq('user_id'), UserGuildSettingsTable.where.eq('guild_id')],
	limit: 1,
});
const FETCH_ALL_USER_GUILD_SETTINGS_CQL = UserGuildSettingsTable.selectCql({
	where: UserGuildSettingsTable.where.eq('user_id'),
});

export class UserSettingsRepository {
	async deleteAllUserGuildSettings(userId: UserID): Promise<void> {
		await deleteOneOrMany(
			UserGuildSettingsTable.deleteCql({
				where: UserGuildSettingsTable.where.eq('user_id'),
			}),
			{user_id: userId},
		);
	}

	async deleteGuildSettings(userId: UserID, guildId: GuildID): Promise<void> {
		await deleteOneOrMany(
			UserGuildSettingsTable.deleteByPk({
				user_id: userId,
				guild_id: guildId,
			}),
		);
	}

	async deleteUserSettings(userId: UserID): Promise<void> {
		await deleteOneOrMany(UserSettingsTable.deleteByPk({user_id: userId}));
	}

	async findGuildSettings(userId: UserID, guildId: GuildID | null): Promise<UserGuildSettings | null> {
		const settings = await fetchOne<UserGuildSettingsRow>(FETCH_USER_GUILD_SETTINGS_CQL, {
			user_id: userId,
			guild_id: guildId ? guildId : 0n,
		});
		return settings ? new UserGuildSettings(settings) : null;
	}

	async findAllGuildSettings(userId: UserID): Promise<Array<UserGuildSettings>> {
		const rows = await fetchMany<UserGuildSettingsRow>(FETCH_ALL_USER_GUILD_SETTINGS_CQL, {
			user_id: userId,
		});
		return rows.map((row) => new UserGuildSettings(row));
	}

	async findSettings(userId: UserID): Promise<UserSettings | null> {
		const settings = await fetchOne<UserSettingsRow>(FETCH_USER_SETTINGS_CQL, {user_id: userId});
		return settings ? new UserSettings(settings) : null;
	}

	async mutateGuildSettings(
		userId: UserID,
		guildId: GuildID,
		mutate: (current: UserGuildSettings | null) => UserGuildSettingsRow | Promise<UserGuildSettingsRow>,
	): Promise<UserGuildSettings> {
		const pk = {user_id: userId, guild_id: guildId};
		for (let attempt = 0; attempt < 10; attempt++) {
			const current = await this.findGuildSettings(userId, guildId);
			const previous = current?.toRow() ?? null;
			const row = {...(await mutate(current)), ...pk, version: nextVersion(previous?.version ?? null)};
			const applied = previous
				? await executeConditional(
						UserGuildSettingsTable.conditionalPatchByPk(
							pk,
							{
								...buildPatchFromData(row, previous, USER_GUILD_SETTINGS_COLUMNS, ['user_id', 'guild_id']),
								version: Db.set(row.version),
							},
							{version: previous.version},
						),
					)
				: await executeConditional(UserGuildSettingsTable.insertIfNotExists(row));
			if (applied) return new UserGuildSettings(row);
		}
		throw new ServiceUnavailableError();
	}

	async upsertGuildSettings(settings: UserGuildSettingsRow): Promise<UserGuildSettings> {
		return this.mutateGuildSettings(settings.user_id, settings.guild_id, () => settings);
	}

	async upsertSettings(settings: UserSettingsRow, base?: UserSettingsRow): Promise<UserSettings> {
		const userId = settings.user_id;
		const result = await executeVersionedUpdate<UserSettingsRow, 'user_id'>(
			() =>
				this.findSettings(userId)
					.then((s) => s?.toRow() ?? null)
					.catch((error) => {
						Logger.error({userId: userId.toString(), error}, 'Failed to fetch settings');
						throw error;
					}),
			(current) => ({
				pk: {user_id: userId},
				patch: buildPatchFromData(settings, current, USER_SETTINGS_COLUMNS, ['user_id']),
			}),
			UserSettingsTable,
			base ? {initialData: base} : undefined,
		);
		if (base) {
			const stored = await this.findSettings(userId);
			if (stored) return stored;
		}
		return new UserSettings({...settings, version: result.finalVersion ?? 1});
	}
}
