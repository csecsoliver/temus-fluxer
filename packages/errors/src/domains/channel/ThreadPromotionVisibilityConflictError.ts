// SPDX-License-Identifier: AGPL-3.0-or-later

import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import {ConflictError} from '@fluxer/errors/src/domains/core/ConflictError';

export class ThreadPromotionVisibilityConflictError extends ConflictError {
	constructor() {
		super({
			code: APIErrorCodes.THREAD_PROMOTION_VISIBILITY_CONFLICT,
		});
	}
}
