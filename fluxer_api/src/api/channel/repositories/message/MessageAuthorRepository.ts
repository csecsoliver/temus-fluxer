// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ChannelID, MessageID, UserID} from '@app/api/BrandedTypes';
import {createChannelID, createMessageID} from '@app/api/BrandedTypes';
import type {MessageDataRepository} from '@app/api/channel/repositories/message/MessageDataRepository';
import {deleteOneOrMany, fetchMany, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import {Messages, MessagesByAuthorV2, OriginMessagesByAuthor} from '@app/api/Tables';
import * as BucketUtils from '@fluxer/snowflake/src/SnowflakeBuckets';

function listMessagesByAuthorQuery(
	table: typeof MessagesByAuthorV2 | typeof OriginMessagesByAuthor,
	limit: number,
	usePagination: boolean,
) {
	return table.select({
		columns: ['channel_id', 'message_id'],
		where: usePagination
			? [table.where.eq('author_id'), table.where.lt('message_id', 'last_message_id')]
			: [table.where.eq('author_id')],
		orderBy: {col: 'message_id', direction: 'DESC'},
		limit,
	});
}

export class MessageAuthorRepository {
	constructor(private messageDataRepo: MessageDataRepository) {}

	async listMessagesByAuthor(
		authorId: UserID,
		limit: number = 1000,
		lastMessageId?: MessageID,
	): Promise<
		Array<{
			channelId: ChannelID;
			messageId: MessageID;
		}>
	> {
		const queries = [MessagesByAuthorV2, OriginMessagesByAuthor].map((table) =>
			listMessagesByAuthorQuery(table, limit + 1, lastMessageId !== undefined),
		);
		const pages = await Promise.all(
			queries.map((query) =>
				fetchMany<{channel_id: bigint; message_id: bigint}>(
					query.bind({
						author_id: authorId,
						...(lastMessageId === undefined ? {} : {last_message_id: lastMessageId}),
					}),
				),
			),
		);
		const results = pages
			.flat()
			.sort((a, b) => (a.message_id > b.message_id ? -1 : a.message_id < b.message_id ? 1 : 0));
		// Keep equal IDs on the same page so existing exclusive snowflake cursors retain both copies.
		const boundary = results[limit - 1]?.message_id;
		return results
			.filter((row, index) => index < limit || row.message_id === boundary)
			.map((row) => ({
				channelId: createChannelID(row.channel_id),
				messageId: createMessageID(row.message_id),
			}));
	}

	async anonymizeMessage(channelId: ChannelID, messageId: MessageID, newAuthorId: UserID): Promise<void> {
		const bucket = BucketUtils.makeBucket(messageId);
		const message = await this.messageDataRepo.getMessage(channelId, messageId);
		if (!message) return;
		if (message.authorId != null) {
			await deleteOneOrMany(
				message.promotionOriginCopy
					? OriginMessagesByAuthor.deleteByPk({
							author_id: message.authorId,
							message_id: messageId,
							channel_id: channelId,
						})
					: MessagesByAuthorV2.deleteByPk({author_id: message.authorId, message_id: messageId}),
			);
		}
		await upsertOne(
			(message.promotionOriginCopy ? OriginMessagesByAuthor : MessagesByAuthorV2).upsertAll({
				author_id: newAuthorId,
				channel_id: channelId,
				message_id: messageId,
			}),
		);
		await upsertOne(
			Messages.patchByPk(
				{
					channel_id: channelId,
					bucket,
					message_id: messageId,
				},
				{
					author_id: Db.set(newAuthorId),
				},
			),
		);
	}
}
