// SPDX-License-Identifier: AGPL-3.0-or-later

import {createChannelID, createMessageID, createUserID} from '@app/api/BrandedTypes';
import {
	fetchMany,
	setCassandraQueryExecutorForTesting,
	shutdownCassandraQueryExecutorForTesting,
	upsertOne,
} from '@app/api/database/CassandraQueryExecution';
import {SavedMessageStore} from '@app/api/saved_messages/SavedMessageStore';
import {SavedMessages, SavedOriginMessages} from '@app/api/Tables';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

const ALICE = createUserID(1_900_000_000_000_001_000n);
const BOB = createUserID(1_900_000_000_000_002_000n);
const MESSAGE = createMessageID(1_900_000_000_000_000_300n);
const PARENT = createChannelID(1_900_000_000_000_000_100n);
const PROMOTED = createChannelID(1_900_000_000_000_000_300n);
const EARLIER = new Date('2026-01-01T00:00:00.000Z');
const LATER = new Date('2026-02-01T00:00:00.000Z');

const originRows = () => fetchMany(SavedOriginMessages.select({}).bind({}));

describe('adopting bookmarks of promoted thread starters', () => {
	beforeEach(() => setCassandraQueryExecutorForTesting(new InMemoryCassandraQueryExecutor()));
	afterEach(() => shutdownCassandraQueryExecutorForTesting());

	function saveOrigin(user_id: typeof ALICE, saved_at: Date) {
		return upsertOne(SavedOriginMessages.upsertAll({user_id, message_id: MESSAGE, channel_id: PROMOTED, saved_at}));
	}

	it('moves each bookmark into the index with its channel and save time', async () => {
		await saveOrigin(ALICE, EARLIER);
		await saveOrigin(BOB, LATER);

		expect(await SavedMessageStore.adoptOriginRows()).toBe(2);

		expect((await SavedMessageStore.readIndex(ALICE, MESSAGE))?.row).toMatchObject({
			channel_id: PROMOTED,
			saved_at: EARLIER,
		});
		expect((await SavedMessageStore.readIndex(BOB, MESSAGE))?.row).toMatchObject({
			channel_id: PROMOTED,
			saved_at: LATER,
		});
		expect(await originRows()).toEqual([]);
		expect(await SavedMessageStore.adoptOriginRows()).toBe(0);
	});

	it('keeps the indexed bookmark of a user who saved both copies', async () => {
		await upsertOne(
			SavedMessages.upsertAll({user_id: ALICE, message_id: MESSAGE, channel_id: PARENT, saved_at: EARLIER}),
		);
		await saveOrigin(ALICE, LATER);

		expect(await SavedMessageStore.adoptOriginRows()).toBe(0);

		expect((await SavedMessageStore.readIndex(ALICE, MESSAGE))?.row).toMatchObject({
			channel_id: PARENT,
			saved_at: EARLIER,
		});
		expect(await originRows()).toEqual([]);
	});

	it('clears unadopted bookmarks when an account is wiped', async () => {
		await saveOrigin(ALICE, EARLIER);
		await saveOrigin(BOB, EARLIER);

		await SavedMessageStore.deleteAllIndex(ALICE);

		expect(await originRows()).toMatchObject([{user_id: BOB}]);
	});
});
