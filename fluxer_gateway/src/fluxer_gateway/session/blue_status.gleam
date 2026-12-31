//// Official clients don't know the `blue` status and show it as offline. They
//// get `online` instead, and their own `online` counts as blue while the
//// user's saved status is blue, so using one doesn't undo the choice.

// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/core/presence.{type Status, Blue, Online}
import fluxer_gateway/core/raw_json.{type RawJson}
import fluxer_gateway/core/session.{type IdentifyFlags}
import fluxer_gateway/session/ready.{type ReadyData}
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/string

/// Every client that understands thread promotion also understands `blue`.
pub fn supported(flags: IdentifyFlags) -> Bool {
  flags.thread_promotion
}

pub fn outbound(
  flags: IdentifyFlags,
  event: String,
  payload: RawJson,
) -> RawJson {
  case supported(flags) || never_has_status(event) {
    True -> payload
    // Quotes inside a JSON string are escaped, so this only matches real keys.
    False ->
      raw_json.replace_bytes(payload, <<"\"status\":\"blue\"":utf8>>, <<
        "\"status\":\"online\"":utf8,
      >>)
  }
}

fn never_has_status(event: String) -> Bool {
  string.starts_with(event, "MESSAGE_") || event == "TYPING_START"
}

pub fn inbound(
  flags: IdentifyFlags,
  prefers_blue: Bool,
  status: Status,
) -> Status {
  case status, prefers_blue && !supported(flags) {
    Online, True -> Blue
    _, _ -> status
  }
}

/// The session's status after the saved one changed. A client that can't tell
/// the two apart won't send an update of its own.
pub fn settings_changed(
  flags: IdentifyFlags,
  was_blue: Bool,
  prefers_blue: Bool,
  status: Status,
) -> Status {
  case supported(flags), was_blue, prefers_blue, status {
    False, True, False, Blue -> Online
    _, _, _, _ -> inbound(flags, prefers_blue, status)
  }
}

/// Whether the saved status is blue when a session starts. A session that moved
/// here after READY no longer has the settings, so its status decides.
pub fn preferred(
  status: Status,
  resume_status: Status,
  ready: Option(ReadyData),
) -> Bool {
  let saved = case ready {
    None -> Error(Nil)
    Some(data) ->
      list.key_find(data.fields, "user_settings")
      |> result.try(raw_json.field(_, "status"))
      |> result.try(raw_json.string)
  }
  case saved {
    Ok(text) -> text == "blue"
    Error(Nil) -> status == Blue || resume_status == Blue
  }
}
