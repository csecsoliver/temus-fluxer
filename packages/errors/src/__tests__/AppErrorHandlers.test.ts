// SPDX-License-Identifier: AGPL-3.0-or-later

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {Locales} from '@fluxer/constants/src/Locales';
import {ThreadPromotionConflictError} from '@fluxer/errors/src/domains/channel/ThreadPromotionConflictError';
import {ThreadPromotionInProgressError} from '@fluxer/errors/src/domains/channel/ThreadPromotionInProgressError';
import {ThreadPromotionNameConflictError} from '@fluxer/errors/src/domains/channel/ThreadPromotionNameConflictError';
import {ThreadPromotionOverwriteLimitError} from '@fluxer/errors/src/domains/channel/ThreadPromotionOverwriteLimitError';
import {ThreadPromotionSourceUnavailableError} from '@fluxer/errors/src/domains/channel/ThreadPromotionSourceUnavailableError';
import {ThreadPromotionVisibilityConflictError} from '@fluxer/errors/src/domains/channel/ThreadPromotionVisibilityConflictError';
import {AppErrorHandler, type BaseHonoEnv} from '@fluxer/errors/src/domains/core/ErrorHandlers';
import {Hono} from 'hono';
import {describe, expect, it} from 'vitest';

function createApp(error: Error, requestLocale?: string, requestId?: string): Hono<BaseHonoEnv> {
	const app = new Hono<BaseHonoEnv>();
	app.onError(AppErrorHandler);
	app.use('*', async (ctx, next) => {
		ctx.set('requestLocale', requestLocale);
		ctx.set('requestId', requestId);
		await next();
	});
	app.get('/test', () => {
		throw error;
	});
	return app;
}

describe('AppErrorHandler i18n fallbacks', () => {
	it.each([
		{
			name: 'uses Accept-Language when middleware locale is missing',
			acceptLanguage: 'fr-CA,fr;q=0.9,en;q=0.8',
			requestLocale: undefined,
			requestId: undefined,
			message: 'Erreur interne du serveur.',
		},
		{
			name: 'prefers the middleware locale over Accept-Language',
			acceptLanguage: 'fr',
			requestLocale: Locales.EN_US,
			requestId: 'request-123',
			message: 'Internal server error.',
		},
		{
			name: 'defaults to English without a locale or language header',
			acceptLanguage: undefined,
			requestLocale: undefined,
			requestId: undefined,
			message: 'Internal server error.',
		},
	])('$name without leaking the internal message', async ({acceptLanguage, requestLocale, requestId, message}) => {
		const error = new Error('Private internal failure');
		const headers = new Headers();
		if (acceptLanguage !== undefined) {
			headers.set('accept-language', acceptLanguage);
		}
		const response = await createApp(error, requestLocale, requestId).request('/test', {headers});
		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({code: APIErrorCodes.INTERNAL_SERVER_ERROR, message});
	});
});

describe('thread promotion errors', () => {
	it.each([
		[new ThreadPromotionConflictError(), APIErrorCodes.THREAD_PROMOTION_CONFLICT, {}],
		[new ThreadPromotionInProgressError(), APIErrorCodes.THREAD_PROMOTION_IN_PROGRESS, {}],
		[new ThreadPromotionNameConflictError(), APIErrorCodes.THREAD_PROMOTION_NAME_CONFLICT, {}],
		[
			new ThreadPromotionNameConflictError(['team-chat-2']),
			APIErrorCodes.THREAD_PROMOTION_NAME_CONFLICT,
			{suggestions: ['team-chat-2']},
		],
		[new ThreadPromotionOverwriteLimitError(100), APIErrorCodes.THREAD_PROMOTION_OVERWRITE_LIMIT, {limit: 100}],
		[new ThreadPromotionSourceUnavailableError(), APIErrorCodes.THREAD_PROMOTION_SOURCE_UNAVAILABLE, {}],
		[new ThreadPromotionVisibilityConflictError(), APIErrorCodes.THREAD_PROMOTION_VISIBILITY_CONFLICT, {}],
	])('returns HTTP 409 with %s', async (error, code, data) => {
		const response = await createApp(error).request('/test');
		const body = await response.json();
		expect(response.status).toBe(409);
		expect(body).toEqual({code, message: expect.any(String), ...data});
		expect(body).not.toHaveProperty('message', code);
		if ('limit' in data) {
			expect(body).toHaveProperty('message', expect.stringContaining(String(data.limit)));
		}
	});
});
