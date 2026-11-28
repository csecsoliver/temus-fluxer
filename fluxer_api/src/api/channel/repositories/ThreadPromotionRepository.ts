// SPDX-License-Identifier: AGPL-3.0-or-later

import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import type {ChannelID, MessageID} from '@app/api/BrandedTypes';
import {executeConditional, fetchOne, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import type {ThreadMessageLinkRow, ThreadPromotionRow} from '@app/api/database/types/ThreadTypes';
import {ThreadMessageLinks, ThreadPromotions, ThreadTransitionLocks} from '@app/api/Tables';
import {ThreadPromotionInProgressError} from '@fluxer/errors/src/domains/channel/ThreadPromotionInProgressError';

const FETCH_PROMOTION = ThreadPromotions.select({where: ThreadPromotions.where.eq('thread_id')});
const FETCH_LINK = ThreadMessageLinks.select({
	where: [ThreadMessageLinks.where.eq('parent_channel_id'), ThreadMessageLinks.where.eq('parent_message_id')],
});

export const TRANSITION_LOCK_TTL_SECONDS = 60;

export class ThreadPromotionRepository {
	get(threadId: ChannelID): Promise<ThreadPromotionRow | null> {
		return fetchOne<ThreadPromotionRow>(FETCH_PROMOTION.bind({thread_id: threadId}));
	}

	claim(row: ThreadPromotionRow): Promise<boolean> {
		return executeConditional(ThreadPromotions.insertIfNotExists(row));
	}

	async stageStarter(threadId: ChannelID, row: Buffer): Promise<void> {
		await upsertOne(ThreadPromotions.patchByPk({thread_id: threadId}, {starter_row: Db.set(row)}));
	}

	async markDetached(threadId: ChannelID, lastMessageId: MessageID | null): Promise<void> {
		await upsertOne(
			ThreadPromotions.patchByPk(
				{thread_id: threadId},
				{
					phase: Db.set('detached'),
					source_parent_last_message_id: lastMessageId === null ? Db.clear() : Db.set(lastMessageId),
					starter_row: Db.clear(),
				},
			),
		);
	}

	async setPhase(threadId: ChannelID, phase: ThreadPromotionRow['phase']): Promise<void> {
		await upsertOne(ThreadPromotions.patchByPk({thread_id: threadId}, {phase: Db.set(phase)}));
	}

	async getLinkedThread(parentId: ChannelID, messageId: MessageID): Promise<ChannelID | null> {
		const row = await fetchOne<ThreadMessageLinkRow>(
			FETCH_LINK.bind({parent_channel_id: parentId, parent_message_id: messageId}),
		);
		return row?.thread_id ?? null;
	}

	async link(parentId: ChannelID, messageId: MessageID, threadId: ChannelID): Promise<boolean> {
		const row = {parent_channel_id: parentId, parent_message_id: messageId, thread_id: threadId};
		if (await executeConditional(ThreadMessageLinks.insertIfNotExists(row))) return true;
		return (await this.getLinkedThread(parentId, messageId)) === threadId;
	}

	async unlink(parentId: ChannelID, messageId: MessageID, threadId: ChannelID): Promise<void> {
		await executeConditional(
			ThreadMessageLinks.conditionalDeleteByPk(
				{parent_channel_id: parentId, parent_message_id: messageId},
				{thread_id: threadId},
			),
		);
	}

	// The durable lock fences destructive I/O even if an API or worker cache lease expires. The bounded
	// TTL (see ThreadTransitionLocks.defaultTtlSeconds) guarantees a crashed holder cannot lock the
	// thread forever: once the row expires, a later operation treats it as absent and re-acquires.
	async withTransition<T>(threadId: ChannelID, fn: () => Promise<T>, wait = false): Promise<T> {
		const token = randomUUID();
		let acquired = false;
		for (let attempt = 0; attempt < (wait ? 6 : 1); attempt++) {
			if (
				await executeConditional(
					ThreadTransitionLocks.insertIfNotExistsWithTtl({thread_id: threadId, token}, TRANSITION_LOCK_TTL_SECONDS),
				)
			) {
				acquired = true;
				break;
			}
			if (wait) await setTimeout(25 * (attempt + 1));
		}
		if (!acquired) throw new ThreadPromotionInProgressError();
		try {
			return await fn();
		} finally {
			await executeConditional(ThreadTransitionLocks.conditionalDeleteByPk({thread_id: threadId}, {token}));
		}
	}
}
