// SPDX-License-Identifier: AGPL-3.0-or-later

/// Internal guild operation name for a thread-to-channel promotion.
pub const operation = "THREAD_PROMOTE"

/// Session-facing dispatch emitted by the guild actor for a promotion.
pub const dispatch = "THREAD_PROMOTED"

/// Upper bound on `source.member_ids`; mirrors the API's MAX_THREAD_MEMBERS.
pub const max_thread_members = 1000

/// Neither name may arrive through generic dispatch or reach a client from it.
pub fn reserved(event: String) -> Bool {
  event == operation || event == dispatch
}
