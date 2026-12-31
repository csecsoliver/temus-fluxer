// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/core/id
import fluxer_gateway/core/presence.{type Status, Blue, Dnd, Idle, Online}
import fluxer_gateway/core/raw_json
import fluxer_gateway/core/session.{type SessionRef, IdentifyFlags}
import fluxer_gateway/session/blue_status
import gleam/dynamic.{type Dynamic}
import gleam/dynamic/decode
import gleam/erlang/process
import gleam/json

import gleeunit/should
import support/presence_scenario as scn
import support/session_harness.{type Frame, Frame} as h

fn flags(ours: Bool) -> session.IdentifyFlags {
  IdentifyFlags(..h.identify("flags").flags, thread_promotion: ours)
}

fn sent(ours: Bool, event: String, text: String) -> String {
  let assert Ok(shown) =
    blue_status.outbound(flags(ours), event, raw_json.wrap_string(text))
    |> raw_json.read(decode.at(["status"], decode.string))
  shown
}

pub fn outbound_shows_online_to_official_clients_only_test() {
  let wire = "{\"status\":\"blue\"}"
  sent(False, "PRESENCE_UPDATE", wire) |> should.equal("online")
  sent(True, "PRESENCE_UPDATE", wire) |> should.equal("blue")
  sent(False, "PRESENCE_UPDATE", "{\"status\":\"dnd\"}") |> should.equal("dnd")
}

pub fn outbound_rewrites_every_member_and_leaves_text_alone_test() {
  let text = "\"status\":\"blue\""
  let wire =
    json.object([
      #(
        "presences",
        json.array(["blue", "idle", "blue"], fn(status) {
          json.object([#("status", json.string(status))])
        }),
      ),
      #("custom_status", json.object([#("text", json.string(text))])),
      #("color", json.string("blue")),
    ])
    |> raw_json.from_json
  let check = fn(raw) {
    let shown = blue_status.outbound(flags(False), "GUILD_CREATE", raw)
    raw_json.read(
      shown,
      decode.at(
        ["presences"],
        decode.list(decode.at(["status"], decode.string)),
      ),
    )
    |> should.equal(Ok(["online", "idle", "online"]))
    raw_json.read(shown, decode.at(["custom_status", "text"], decode.string))
    |> should.equal(Ok(text))
    raw_json.read(shown, decode.at(["color"], decode.string))
    |> should.equal(Ok("blue"))
  }
  check(wire)
  check(raw_json.pack(wire, 1))
}

pub fn outbound_returns_an_untouched_payload_as_it_was_test() {
  let packed = raw_json.pack(raw_json.wrap_string("{\"status\":\"idle\"}"), 1)
  blue_status.outbound(flags(False), "GUILD_CREATE", packed)
  |> should.equal(packed)
}

pub fn inbound_online_counts_as_blue_while_blue_is_saved_test() {
  blue_status.inbound(flags(False), True, Online) |> should.equal(Blue)
  blue_status.inbound(flags(False), True, Dnd) |> should.equal(Dnd)
  blue_status.inbound(flags(False), False, Online) |> should.equal(Online)
  blue_status.inbound(flags(True), True, Online) |> should.equal(Online)
}

fn settings(status: String) -> json.Json {
  json.object([#("status", json.string(status))])
}

fn status_at(data: Dynamic, path: List(String)) -> Result(String, Nil) {
  case decode.run(data, decode.at(path, decode.string)) {
    Ok(found) -> Ok(found)
    Error(_) -> Error(Nil)
  }
}

fn with_session(
  ours: Bool,
  saved: String,
  run: fn(SessionRef, h.FakeSocket, Dynamic) -> Nil,
) -> Nil {
  let me = h.unique_user()
  use <- h.with_api(
    h.session_api(
      h.session_data_with(me, False, [], [#("user_settings", settings(saved))]),
    ),
  )
  let socket = h.fake_socket()
  let identify = h.identify("blue-status")
  let assert Ok(ref) =
    h.start_session(
      session.Identify(
        ..identify,
        flags: IdentifyFlags(..identify.flags, thread_promotion: ours),
      ),
      socket,
    )
  let assert Ok(Frame(_, "READY", ready)) = h.await_event(socket, "READY", 8000)
  run(ref, socket, ready)
  h.terminate(ref)
}

fn report(ref: SessionRef, status: String) -> Status {
  let assert Ok(data) =
    json.parse(json.to_string(settings(status)), decode.dynamic)
  process.send(ref.inbox, session.SocketOp(session.PresenceUpdate(data)))
  h.state_of(ref).status
}

fn save(
  ref: SessionRef,
  socket: h.FakeSocket,
  status: String,
) -> #(Status, Result(String, Nil)) {
  process.send(
    ref.inbox,
    session.Dispatch(
      "USER_SETTINGS_UPDATE",
      raw_json.from_json(settings(status)),
    ),
  )
  let assert Ok(Frame(_, _, data)) =
    h.await_event(socket, "USER_SETTINGS_UPDATE", 3000)
  #(h.state_of(ref).status, status_at(data, ["status"]))
}

pub fn official_client_sees_online_and_keeps_the_user_blue_test() {
  use ref, socket, ready <- with_session(False, "blue")
  status_at(ready, ["user_settings", "status"]) |> should.equal(Ok("online"))
  h.state_of(ref).status |> should.equal(Blue)
  report(ref, "idle") |> should.equal(Idle)
  report(ref, "online") |> should.equal(Blue)
  // Saving another status elsewhere takes effect, and so does going back.
  save(ref, socket, "online") |> should.equal(#(Online, Ok("online")))
  report(ref, "online") |> should.equal(Online)
  save(ref, socket, "blue") |> should.equal(#(Blue, Ok("online")))
}

pub fn our_client_sees_blue_and_decides_its_own_status_test() {
  use ref, socket, ready <- with_session(True, "blue")
  status_at(ready, ["user_settings", "status"]) |> should.equal(Ok("blue"))
  report(ref, "online") |> should.equal(Online)
  save(ref, socket, "blue") |> should.equal(#(Online, Ok("blue")))
}

fn friend_status(ours: Bool) -> #(List(String), Result(String, Nil)) {
  let me = h.unique_user()
  let friend = h.unique_user()
  let row =
    json.object([
      #("id", id.json(friend)),
      #("type", json.int(1)),
      #("user", h.user_json(friend, False)),
    ])
  let fake = scn.fake_session(friend, friend)
  let _ = scn.connect(fake, Blue, [me])
  scn.sync(friend)
  use <- h.with_api(
    h.session_api(
      h.session_data_with(me, False, [], [
        #("relationships", json.preprocessed_array([row])),
      ]),
    ),
  )
  let socket = h.fake_socket()
  let identify = h.identify("blue-friend")
  let assert Ok(ref) =
    h.start_session(
      session.Identify(
        ..identify,
        flags: IdentifyFlags(..identify.flags, thread_promotion: ours),
      ),
      socket,
    )
  let assert Ok(Frame(_, "READY", ready)) = h.await_event(socket, "READY", 8000)
  let assert Ok(initial) =
    decode.run(
      ready,
      decode.at(
        ["presences"],
        decode.list(decode.at(["status"], decode.string)),
      ),
    )
  process.send(
    ref.inbox,
    session.Dispatch(
      "PRESENCE_UPDATE",
      raw_json.from_json(
        json.object([
          #("user", json.object([#("id", id.json(friend))])),
          #("status", json.string("blue")),
          #("afk", json.bool(False)),
          #("mobile", json.bool(True)),
          #("custom_status", json.null()),
        ]),
      ),
    ),
  )
  let update =
    h.await_frame(socket, 3000, fn(frame: Frame) {
      case frame {
        Frame(_, "PRESENCE_UPDATE", _) -> True
        _ -> False
      }
    })
  let shown = case update {
    Ok(Frame(_, _, data)) -> status_at(data, ["status"])
    _ -> Error(Nil)
  }
  h.terminate(ref)
  #(initial, shown)
}

pub fn a_blue_friend_is_online_in_official_clients_test() {
  friend_status(False) |> should.equal(#(["online"], Ok("online")))
  friend_status(True) |> should.equal(#(["blue"], Ok("blue")))
}
