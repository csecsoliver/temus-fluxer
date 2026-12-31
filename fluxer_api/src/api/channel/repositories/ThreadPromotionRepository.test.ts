// SPDX-License-Identifier: AGPL-3.0-or-later

import {createChannelID} from '@app/api/BrandedTypes';
import {
	ThreadPromotionRepository,
	TRANSITION_LOCK_TTL_SECONDS,
} from '@app/api/channel/repositories/ThreadPromotionRepository';
import {
	executeConditional,
	fetchOne,
	setCassandraQueryExecutorForTesting,
} from '@app/api/database/CassandraQueryExecution';
import {ThreadTransitionLocks} from '@app/api/Tables';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';
import {ThreadPromotionInProgressError} from '@fluxer/errors/src/domains/channel/ThreadPromotionInProgressError';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

const THREAD = createChannelID(1_900_000_000_000_000_500n);

const FETCH_LOCK = ThreadTransitionLocks.select({where: ThreadTransitionLocks.where.eq('thread_id')});

describe('thread transition locks', () => {
	let executor: InMemoryCassandraQueryExecutor;
	const repository = new ThreadPromotionRepository();

	beforeEach(() => {
		executor = new InMemoryCassandraQueryExecutor();
		setCassandraQueryExecutorForTesting(executor);
	});

	afterEach(() => {
		setCassandraQueryExecutorForTesting(null);
	});

	it('acquires and releases the lock around the critical section', async () => {
		const result = await repository.withTransition(THREAD, async () => 'done');
		expect(result).toBe('done');
		expect(await fetchOne(FETCH_LOCK.bind({thread_id: THREAD}))).toBeNull();
	});

	it('bounds the lock with a TTL so an expired lock is re-acquired cleanly', async () => {
		// Simulate a crashed holder: the lock row exists with the table TTL applied.
		expect(
			await executeConditional(
				ThreadTransitionLocks.insertIfNotExistsWithTtl(
					{thread_id: THREAD, token: 'crashed-holder'},
					TRANSITION_LOCK_TTL_SECONDS,
				),
			),
		).toBe(true);
		expect(ThreadTransitionLocks.defaultTtlSeconds).toBe(TRANSITION_LOCK_TTL_SECONDS);

		// While the lock is live, another operation cannot acquire it.
		await expect(repository.withTransition(THREAD, async () => 'blocked', false)).rejects.toBeInstanceOf(
			ThreadPromotionInProgressError,
		);
		expect(await fetchOne(FETCH_LOCK.bind({thread_id: THREAD}))).toMatchObject({token: 'crashed-holder'});

		// Once the TTL elapses the row is treated as absent: a subsequent operation acquires the lock,
		// runs, and releases it cleanly.
		executor.advanceClockForTesting((TRANSITION_LOCK_TTL_SECONDS + 1) * 1000);
		expect(await fetchOne(FETCH_LOCK.bind({thread_id: THREAD}))).toBeNull();
		// The stale token can no longer delete the row (the condition fails on the absent/expired row).
		expect(
			await executeConditional(
				ThreadTransitionLocks.conditionalDeleteByPk({thread_id: THREAD}, {token: 'crashed-holder'}),
			),
		).toBe(false);
		expect(await repository.withTransition(THREAD, async () => 'recovered')).toBe('recovered');
		expect(await fetchOne(FETCH_LOCK.bind({thread_id: THREAD}))).toBeNull();
	});

	it('applies the table default TTL to plain insert-if-not-exists lock rows', async () => {
		expect(
			await executeConditional(ThreadTransitionLocks.insertIfNotExists({thread_id: THREAD, token: 'holder'})),
		).toBe(true);
		await expect(repository.withTransition(THREAD, async () => 'blocked', false)).rejects.toBeInstanceOf(
			ThreadPromotionInProgressError,
		);
		executor.advanceClockForTesting((TRANSITION_LOCK_TTL_SECONDS + 1) * 1000);
		expect(await repository.withTransition(THREAD, async () => 'recovered')).toBe('recovered');
	});
});
