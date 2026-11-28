// SPDX-License-Identifier: AGPL-3.0-or-later

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {ConflictError} from '@fluxer/errors/src/domains/core/ConflictError';

export class ThreadPromotionOverwriteLimitError extends ConflictError {
	constructor(limit: number) {
		super({
			code: APIErrorCodes.THREAD_PROMOTION_OVERWRITE_LIMIT,
			messageVariables: {limit},
			data: {limit},
		});
	}
}
