// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/core/dispatch_facts
import fluxer_gateway/core/raw_json.{type RawJson}
import fluxer_gateway/session/reactions
import fluxer_gateway/session/replay_buffer.{
  type Entry, type Kind, type Scope, Entry, Fact, PromotedFrame, PromotionFrame,
  Reference, RegularFrame, Scope, ThreadFrame, UnknownFrame,
}
import fluxer_gateway/session/replay_preflight
import gleam/int
import gleam/json
import gleam/list
import gleam/option.{None, Some}

const guild = 1

const thread = 100

const parent = 10

fn raw(value: json.Json) -> RawJson {
  raw_json.from_json(value)
}

fn frame(seq: Int, event: String, payload: json.Json) -> Entry {
  Entry(seq:, event:, payload: raw(payload))
}

fn scoped(entry: Entry, channel: Int, kind: Kind) -> #(Entry, Scope) {
  #(entry, Scope(guild:, channel:, kind:))
}

fn reply(id: Int, channel: Int, referenced: Int) -> json.Json {
  json.object([
    #("id", json.string(int_text(id))),
    #("channel_id", json.string(int_text(channel))),
    #("guild_id", json.string(int_text(guild))),
    #("type", json.int(19)),
    #(
      "message_reference",
      json.object([
        #("message_id", json.string("5")),
        #("channel_id", json.string(int_text(referenced))),
        #("guild_id", json.string(int_text(guild))),
      ]),
    ),
  ])
}

fn int_text(value: Int) -> String {
  int.to_string(value)
}

fn promoted(action: String, with_source: Bool) -> json.Json {
  let source = case with_source {
    True -> [
      #(
        "source",
        json.object([
          #("parent_id", json.string(int_text(parent))),
          #("parent_message_id", json.string(int_text(thread))),
        ]),
      ),
    ]
    False -> []
  }
  json.object([
    #("action", json.string(action)),
    #("guild_id", json.string(int_text(guild))),
    #("channel_id", json.string(int_text(thread))),
    #("promotion_id", json.string("400")),
    ..source
  ])
}

// C1: replies inside an ordinary active thread reference the thread itself;
// they are ordinary traffic and must not cost a guild round trip.
pub fn replies_in_an_active_thread_need_no_guild_check_test() {
  let frames = [
    scoped(
      frame(1, "MESSAGE_CREATE", reply(900, thread, thread)),
      thread,
      ThreadFrame,
    ),
    scoped(
      frame(2, "MESSAGE_UPDATE", reply(900, thread, thread)),
      thread,
      ThreadFrame,
    ),
  ]
  assert replay_preflight.relevant(frames) == []
}

// C2: archived or deleted ordinary threads are not promotion state.
pub fn archived_and_deleted_thread_frames_need_no_guild_check_test() {
  let archived =
    json.object([
      #("id", json.string(int_text(thread))),
      #("guild_id", json.string(int_text(guild))),
      #("thread_metadata", json.object([#("archived", json.bool(True))])),
    ])
  let frames = [
    scoped(frame(1, "THREAD_UPDATE", archived), thread, ThreadFrame),
    scoped(frame(2, "THREAD_DELETE", archived), thread, ThreadFrame),
    scoped(frame(3, "MESSAGE_CREATE", reply(901, 20, 20)), 20, RegularFrame),
    scoped(frame(4, "TYPING_START", json.object([])), 20, UnknownFrame),
  ]
  assert replay_preflight.relevant(frames) == []
}

// C3: only promotion frames, promoted-channel traffic and the thread-era
// frames of a promotion in the window are checked, as compact facts.
pub fn promotion_windows_ship_compact_facts_only_test() {
  let frames = [
    scoped(
      frame(1, "MESSAGE_CREATE", reply(900, thread, thread)),
      thread,
      ThreadFrame,
    ),
    scoped(frame(2, "MESSAGE_CREATE", reply(901, 20, 20)), 20, RegularFrame),
    scoped(
      frame(3, "THREAD_PROMOTED", promoted("upsert", True)),
      thread,
      PromotionFrame,
    ),
    scoped(frame(4, "MESSAGE_CREATE", reply(902, 30, 30)), 30, PromotedFrame),
  ]
  assert replay_preflight.relevant(frames)
    == [
      Fact(
        event: "MESSAGE_CREATE",
        channel: thread,
        kind: ThreadFrame,
        promotion: None,
        action: None,
        references: Ok([]),
      ),
      Fact(
        event: "THREAD_PROMOTED",
        channel: thread,
        kind: PromotionFrame,
        promotion: Some(400),
        action: Some("upsert"),
        references: Ok([Reference(parent, True)]),
      ),
      Fact(
        event: "MESSAGE_CREATE",
        channel: 30,
        kind: PromotedFrame,
        promotion: None,
        action: None,
        references: Ok([]),
      ),
    ]
}

pub fn facts_name_only_cross_channel_and_starter_references_test() {
  let scope = Scope(guild:, channel: thread, kind: ThreadFrame)
  let same = frame(1, "MESSAGE_CREATE", reply(900, thread, thread))
  assert { replay_buffer.fact(same, scope) }.references == Ok([])
  let cross = frame(2, "MESSAGE_CREATE", reply(901, thread, 77))
  assert { replay_buffer.fact(cross, scope) }.references
    == Ok([Reference(77, True)])
  let starter =
    json.object([
      #("id", json.string("903")),
      #("channel_id", json.string(int_text(thread))),
      #("type", json.int(21)),
      #(
        "message_reference",
        json.object([
          #("message_id", json.string(int_text(thread))),
          #("channel_id", json.string(int_text(parent))),
        ]),
      ),
    ])
  assert { replay_buffer.fact(frame(3, "MESSAGE_CREATE", starter), scope) }.references
    == Ok([Reference(parent, True)])
  let forwarded =
    json.object([
      #("id", json.string("904")),
      #("channel_id", json.string(int_text(thread))),
      #(
        "message_reference",
        json.object([
          #("message_id", json.string("1")),
          #("channel_id", json.string("55")),
          #("guild_id", json.string("2")),
        ]),
      ),
    ])
  assert { replay_buffer.fact(frame(4, "MESSAGE_CREATE", forwarded), scope) }.references
    == Ok([])
  let removal =
    frame(5, "THREAD_PROMOTED", promoted("remove_thread_view", False))
  let fact =
    replay_buffer.fact(
      removal,
      Scope(guild:, channel: thread, kind: PromotionFrame),
    )
  assert fact.references == Ok([])
  assert fact.action == Some("remove_thread_view")
}

// H6: a debounced reaction keeps the scope it arrived with.
pub fn debounced_reactions_keep_their_replay_scope_test() {
  let payload =
    raw(
      json.object([
        #("guild_id", json.string(int_text(guild))),
        #("channel_id", json.string(int_text(thread))),
        #("message_id", json.string("900")),
        #("user_id", json.string("2")),
        #("emoji", json.object([#("name", json.string("x"))])),
      ]),
    )
  let assert dispatch_facts.Reaction(facts) =
    dispatch_facts.scan("MESSAGE_REACTION_ADD", payload).detail
  let scope = Some(Scope(guild:, channel: thread, kind: PromotedFrame))
  let reactions.Buffered(held, _) =
    reactions.hold_scoped(reactions.new(), facts, payload, scope)
  let #(_, frames) = reactions.flush_scoped(held)
  assert list.map(frames, fn(found) { #(found.0, found.2) })
    == [#("MESSAGE_REACTION_ADD", scope)]
}
