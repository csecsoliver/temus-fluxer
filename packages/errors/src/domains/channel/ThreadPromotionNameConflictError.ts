// SPDX-License-Identifier: AGPL-3.0-or-later

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {ConflictError} from '@fluxer/errors/src/domains/core/ConflictError';

export class ThreadPromotionNameConflictError extends ConflictError {
	constructor(suggestions?: Array<string>) {
		super({
			code: APIErrorCodes.THREAD_PROMOTION_NAME_CONFLICT,
			data: suggestions === undefined ? undefined : {suggestions},
		});
	}
}
