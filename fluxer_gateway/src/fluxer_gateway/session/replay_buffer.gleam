// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/core/json_tree.{type JsonTree}
import fluxer_gateway/core/raw_json.{type RawJson}
import gleam/int
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/string

pub type Entry {
  Entry(seq: Int, event: String, payload: RawJson)
  GuildEntry(seq: Int, event: String, payload: RawJson, scope: Scope)
}

pub type Scope {
  Scope(guild: Int, channel: Int, kind: Kind)
}

pub type Kind {
  ThreadFrame
  RegularFrame
  UnknownFrame
  PromotionFrame
  /// A regular-channel frame for a channel the guild knows was promoted.
  PromotedFrame
}

/// Payload-free replay metadata. Resume preflight ships these to the guild
/// owner instead of raw frames, so a check costs a few words per frame.
pub type Fact {
  Fact(
    event: String,
    channel: Int,
    kind: Kind,
    promotion: Option(Int),
    action: Option(String),
    references: Result(List(Reference), Nil),
  )
}

/// A channel the replayed frame exposes data from. `history` is set when the
/// frame names a message there (a starter or cross-channel reference).
pub type Reference {
  Reference(channel: Int, history: Bool)
}

pub fn fact(entry: Entry, scope: Scope) -> Fact {
  let wire = json_tree.from_raw(entry.payload)
  let #(promotion, action, references) = case scope.kind {
    PromotionFrame -> #(
      json_tree.snowflake_field(wire, "promotion_id") |> option.from_result,
      json_tree.field(wire, "action")
        |> result.try(json_tree.string)
        |> option.from_result,
      promotion_references(wire),
    )
    _ ->
      case string.starts_with(entry.event, "MESSAGE_") {
        True -> #(None, None, message_references(wire, scope))
        False -> #(None, None, starter_references(wire))
      }
  }
  Fact(
    event: entry.event,
    channel: scope.channel,
    kind: scope.kind,
    promotion:,
    action:,
    references:,
  )
}

fn promotion_references(wire: JsonTree) -> Result(List(Reference), Nil) {
  case json_tree.field(wire, "source") {
    Error(Nil) -> Ok([])
    Ok(source) -> {
      use parent <- result.map(json_tree.snowflake_field(source, "parent_id"))
      [
        Reference(
          parent,
          json_tree.snowflake_field(source, "parent_message_id") |> result.is_ok,
        ),
      ]
    }
  }
}

fn message_references(
  wire: JsonTree,
  scope: Scope,
) -> Result(List(Reference), Nil) {
  let starter =
    json_tree.field(wire, "type") |> result.try(json_tree.int) == Ok(21)
  case json_tree.field(wire, "message_reference") {
    Error(Nil) if starter -> Error(Nil)
    Error(Nil) -> Ok([])
    Ok(reference) -> {
      let guild = json_tree.snowflake_field(reference, "guild_id")
      case json_tree.snowflake_field(reference, "channel_id"), guild {
        _, Ok(other) if other != scope.guild -> Ok([])
        Ok(channel), _ if starter || channel != scope.channel ->
          Ok([Reference(channel, True)])
        Ok(_), _ -> Ok([])
        Error(Nil), _ if starter -> Error(Nil)
        Error(Nil), _ -> Ok([])
      }
    }
  }
}

fn starter_references(wire: JsonTree) -> Result(List(Reference), Nil) {
  case
    json_tree.field(wire, "parent_message_id") |> result.try(json_tree.expand)
  {
    Error(Nil) | Ok(json_tree.Null) -> Ok([])
    Ok(_) -> {
      use parent <- result.map(json_tree.snowflake_field(wire, "parent_id"))
      [Reference(parent, True)]
    }
  }
}

pub fn scope(entry: Entry) -> Option(Scope) {
  case entry {
    GuildEntry(scope:, ..) -> Some(scope)
    Entry(event:, payload:, ..) ->
      infer_scope(
        event,
        payload,
        snowflake_field(payload, "guild_id"),
        UnknownFrame,
      )
  }
}

pub fn infer_scope(
  event: String,
  payload: RawJson,
  guild: Option(Int),
  kind: Kind,
) -> Option(Scope) {
  use guild <- option.then(guild)
  let #(target, kind) = case event {
    "THREAD_PROMOTED" -> #(
      snowflake_field(payload, "channel_id"),
      PromotionFrame,
    )
    "THREAD_CREATE"
    | "THREAD_UPDATE"
    | "THREAD_DELETE"
    | "THREAD_MEMBER_UPDATE"
    | "THREAD_MEMBERS_UPDATE" -> #(snowflake_field(payload, "id"), ThreadFrame)
    "CHANNEL_CREATE" | "CHANNEL_UPDATE" | "CHANNEL_DELETE" -> #(
      snowflake_field(payload, "id"),
      kind,
    )
    _ -> #(snowflake_field(payload, "channel_id"), kind)
  }
  use channel <- option.map(target)
  Scope(guild:, channel:, kind:)
}

fn snowflake_field(payload: RawJson, key: String) -> Option(Int) {
  raw_json.field(payload, key)
  |> result.try(raw_json.snowflake)
  |> option.from_result
}

pub opaque type ReplayBuffer {
  ReplayBuffer(front: List(Entry), back: List(Entry), count: Int, bytes: Int)
}

pub type Pushed {
  Kept(buffer: ReplayBuffer, evicted_up_to: Int)
  Oversized
}

const max_entries = 4096

const max_total_bytes = 16_777_216

const max_entry_bytes = 2_097_152

const max_transfer_bytes = 4_194_304

const entry_overhead_bytes = 64

pub fn new() -> ReplayBuffer {
  ReplayBuffer(front: [], back: [], count: 0, bytes: 0)
}

pub fn from_entries(entries: List(Entry)) -> ReplayBuffer {
  list.fold(entries, new(), fn(buffer, entry) {
    case push(buffer, entry) {
      Kept(buffer, _) -> buffer
      Oversized -> buffer
    }
  })
}

pub fn size(buffer: ReplayBuffer) -> Int {
  buffer.count
}

fn entry_bytes(entry: Entry) -> Int {
  raw_json.byte_size(entry.payload)
  + string.code_unit_size(entry.event)
  + entry_overhead_bytes
}

pub fn push(buffer: ReplayBuffer, entry: Entry) -> Pushed {
  let size = entry_bytes(entry)
  case size > max_entry_bytes {
    True -> Oversized
    False -> {
      let grown =
        ReplayBuffer(
          ..buffer,
          back: [entry, ..buffer.back],
          count: buffer.count + 1,
          bytes: buffer.bytes + size,
        )
      trim(grown, 0)
    }
  }
}

fn trim(buffer: ReplayBuffer, evicted: Int) -> Pushed {
  case buffer.count > max_entries || buffer.bytes > max_total_bytes {
    False -> Kept(buffer, evicted)
    True ->
      case pop_front(buffer) {
        Ok(#(entry, rest)) -> trim(rest, int.max(evicted, entry.seq))
        Error(Nil) -> Kept(buffer, evicted)
      }
  }
}

fn pop_front(buffer: ReplayBuffer) -> Result(#(Entry, ReplayBuffer), Nil) {
  case buffer.front {
    [entry, ..rest] ->
      Ok(#(
        entry,
        ReplayBuffer(
          ..buffer,
          front: rest,
          count: buffer.count - 1,
          bytes: buffer.bytes - entry_bytes(entry),
        ),
      ))
    [] ->
      case buffer.back {
        [] -> Error(Nil)
        back ->
          pop_front(ReplayBuffer(..buffer, front: list.reverse(back), back: []))
      }
  }
}

pub fn to_list(buffer: ReplayBuffer) -> List(Entry) {
  list.append(buffer.front, list.reverse(buffer.back))
}

pub fn ack(buffer: ReplayBuffer, seq: Int) -> ReplayBuffer {
  case pop_front(buffer) {
    Ok(#(entry, rest)) if entry.seq <= seq -> ack(rest, seq)
    _ -> buffer
  }
}

pub fn after(buffer: ReplayBuffer, seq: Int) -> List(Entry) {
  buffer |> to_list |> list.filter(fn(entry) { entry.seq > seq })
}

pub fn transfer(buffer: ReplayBuffer) -> #(List(Entry), Int) {
  let entries = to_list(buffer)
  let total =
    list.fold(entries, 0, fn(sum, entry) {
      sum + raw_json.byte_size(entry.payload)
    })
  trim_transfer(entries, total, 0)
}

fn trim_transfer(
  entries: List(Entry),
  total: Int,
  dropped_up_to: Int,
) -> #(List(Entry), Int) {
  case total <= max_transfer_bytes, entries {
    True, _ -> #(entries, dropped_up_to)
    False, [] -> #([], dropped_up_to)
    False, [dropped, ..rest] ->
      trim_transfer(
        rest,
        int.max(0, total - raw_json.byte_size(dropped.payload)),
        int.max(dropped_up_to, dropped.seq),
      )
  }
}
