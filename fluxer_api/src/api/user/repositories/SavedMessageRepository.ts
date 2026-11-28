// SPDX-License-Identifier: AGPL-3.0-or-later

import {type ChannelID, createMessageID, type MessageID, type UserID} from '@app/api/BrandedTypes';
import {
	deleteOneOrMany,
	executeConditional,
	fetchMany,
	fetchOne,
	upsertOne,
} from '@app/api/database/CassandraQueryExecution';
import type {SavedMessageRow} from '@app/api/database/types/UserTypes';
import {SavedMessage} from '@app/api/models/SavedMessage';
import {SavedMessages, SavedOriginMessages} from '@app/api/Tables';
import {generateSnowflake} from '@fluxer/snowflake/src/Snowflake';

const savedMessageTables = [SavedMessages, SavedOriginMessages];

export class SavedMessageRepository {
	async countSavedMessages(userId: UserID): Promise<number> {
		const counts = await Promise.all(
			savedMessageTables.map((table) =>
				fetchOne<{count: bigint}>(table.selectCountCql({where: table.where.eq('user_id')}), {user_id: userId}),
			),
		);
		return counts.reduce((total, count) => total + Number(count?.count ?? 0n), 0);
	}

	async listSavedMessages(
		userId: UserID,
		limit: number = 25,
		before: MessageID = createMessageID(generateSnowflake()),
		beforeChannelId?: ChannelID,
	): Promise<Array<SavedMessage>> {
		const pages = await Promise.all(
			savedMessageTables.map((table) =>
				fetchMany<SavedMessageRow>(
					table
						.select({
							where: [
								table.where.eq('user_id'),
								beforeChannelId === undefined
									? table.where.lt('message_id', 'before')
									: table.where.lte('message_id', 'before'),
							],
							orderBy: {col: 'message_id', direction: 'DESC'},
							limit: limit + 2,
						})
						.bind({user_id: userId, before}),
				),
			),
		);
		const sorted = pages
			.flat()
			.filter((row) => beforeChannelId === undefined || row.message_id < before || row.channel_id < beforeChannelId)
			.sort((a, b) => {
				if (a.message_id !== b.message_id) return a.message_id > b.message_id ? -1 : 1;
				return a.channel_id > b.channel_id ? -1 : 1;
			});
		// Legacy numeric cursors still see both copies if a pair falls on a page boundary.
		const boundary = beforeChannelId === undefined ? sorted[limit - 1]?.message_id : undefined;
		return sorted
			.filter((row, index) => index < limit || row.message_id === boundary)
			.map((row) => new SavedMessage(row));
	}

	async createSavedMessage(
		userId: UserID,
		channelId: ChannelID,
		messageId: MessageID,
		promotionCopy = false,
	): Promise<SavedMessage> {
		const savedMessageRow: SavedMessageRow = {
			user_id: userId,
			channel_id: channelId,
			message_id: messageId,
			saved_at: new Date(),
		};
		await upsertOne((promotionCopy ? SavedOriginMessages : SavedMessages).upsertAll(savedMessageRow));
		return new SavedMessage(savedMessageRow);
	}

	async deleteSavedMessage(userId: UserID, messageId: MessageID, channelId?: ChannelID): Promise<void> {
		const pk = {user_id: userId, message_id: messageId};
		if (channelId === undefined) {
			await deleteOneOrMany(SavedMessages.deleteByPk(pk));
			return;
		}
		await executeConditional(SavedMessages.conditionalDeleteByPk(pk, {channel_id: channelId}));
		await deleteOneOrMany(SavedOriginMessages.deleteByPk({...pk, channel_id: channelId}));
	}

	async deleteAllSavedMessages(userId: UserID): Promise<void> {
		await Promise.all(
			savedMessageTables.map((table) =>
				deleteOneOrMany(table.delete({where: table.where.eq('user_id')}).bind({user_id: userId})),
			),
		);
	}
}
