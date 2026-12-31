// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/core/guild_create.{
  type GuildCreate, Available, ReadyGuild, Unavailable,
}
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/json_scan
import fluxer_gateway/core/presence.{type Presence}
import fluxer_gateway/core/raw_json.{type RawJson}
import fluxer_gateway/gateway/sharding
import fluxer_gateway/session/payload
import gleam/bit_array
import gleam/dict.{type Dict}
import gleam/dynamic/decode.{type Decoder}
import gleam/int
import gleam/json.{type Json}
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/set

pub type ReadyData {
  ReadyData(
    fields: List(#(String, RawJson)),
    thread_capable: Bool,
    relationships: List(RawJson),
    users: Dict(Int, RawJson),
    sessions: RawJson,
  )
}

pub type Build {
  Build(
    data: ReadyData,
    session_id: String,
    version: Int,
    shard: Option(#(Int, Int)),
    bot: Bool,
    staff: Bool,
    guilds: List(GuildId),
    collected: List(GuildCreate),
    presences: List(Presence),
    timings: Option(Json),
    static_client_session_id: Option(String),
  )
}

pub type Built {
  Built(payload: RawJson, guild_members: List(#(Int, List(Int))))
}

const replaced_fields = [
  "guilds", "sessions", "presences", "users", "version", "session_id",
  "relationships", "shard", "_timings_gw", "stage_channels",
  "stage_channels_everyone", "static_client_session_id",
]

pub fn empty() -> ReadyData {
  ReadyData(
    fields: [],
    thread_capable: False,
    relationships: [],
    users: dict.new(),
    sessions: no_sessions(),
  )
}

pub fn no_sessions() -> RawJson {
  raw_json.wrap(<<"[]":utf8>>)
}

pub fn unavailable_guild(guild: GuildId, hidden: Bool) -> RawJson {
  let base = [
    #("id", id.json(id.guild_id_to_int(guild))),
    #("unavailable", json.bool(True)),
  ]
  let fields = case hidden {
    True -> list.append(base, [#("unavailable_hidden", json.bool(True))])
    False -> base
  }
  raw_json.from_json(json.object(fields))
}

pub fn deleted_guild(guild: GuildId) -> RawJson {
  raw_json.from_json(json.object([#("id", id.json(id.guild_id_to_int(guild)))]))
}

pub fn build(build: Build) -> RawJson {
  assemble(build).payload
}

pub fn assemble(build: Build) -> Built {
  let chronological = list.reverse(build.collected)
  let #(guilds, member_users, guild_members) = case build.bot {
    True -> #(
      list.map(build.guilds, fn(guild) { unavailable_guild(guild, False) }),
      dict.new(),
      [],
    )
    False -> full_guilds(chronological, build.guilds)
  }
  let users = case build.bot {
    True -> []
    False ->
      build.data.users
      |> dict.merge(member_users)
      |> dict.values
  }
  let presences = case build.bot {
    True -> []
    False -> dedup_presences(build.presences)
  }
  let base =
    list.filter(build.data.fields, fn(entry) {
      !list.contains(replaced_fields, entry.0)
      && { build.staff || entry.0 != "_timings" }
    })
    |> list.map(fn(entry) {
      case entry.0 {
        "read_states" -> #(
          "read_states",
          filter_read_states(
            entry.1,
            build.data.thread_capable,
            promoted_visible_channels(guilds),
          ),
        )
        _ -> entry
      }
    })
  let fields =
    list.flatten([
      base,
      [
        #("relationships", raw_json.array(build.data.relationships)),
        #("guilds", raw_json.array(guilds)),
        #("sessions", build.data.sessions),
        #("presences", raw_json.array(list.map(presences, presence.wire))),
        #("users", raw_json.array(users)),
        #("version", raw_json.from_json(json.int(build.version))),
        #("session_id", raw_json.from_json(json.string(build.session_id))),
      ],
      case build.static_client_session_id {
        Some(id) -> [
          #("static_client_session_id", raw_json.from_json(json.string(id))),
        ]
        None -> []
      },
      case build.shard {
        Some(shard) -> [
          #("shard", raw_json.from_json(sharding.shard_to_json(shard))),
        ]
        None -> []
      },
      stage_fields(),
      case build.staff, build.timings {
        True, Some(timings) -> [#("_timings_gw", raw_json.from_json(timings))]
        _, _ -> []
      },
    ])
  Built(payload: raw_json.object(fields), guild_members:)
}

fn dedup_presences(presences: List(Presence)) -> List(Presence) {
  presences
  |> list.fold(dict.new(), fn(acc, p) {
    dict.insert(acc, id.user_id_to_int(presence.user(p)), p)
  })
  |> dict.values
}

fn full_guilds(
  chronological: List(GuildCreate),
  all_guilds: List(GuildId),
) -> #(List(RawJson), Dict(Int, RawJson), List(#(Int, List(Int)))) {
  let #(wires, users, guild_members) =
    list.fold(chronological, #([], dict.new(), []), fn(acc, collected) {
      let #(out, users, guild_members) = acc
      case collected {
        Unavailable(guild, hidden) -> #(
          [unavailable_guild(guild, hidden), ..out],
          users,
          guild_members,
        )
        Available(guild, body) -> {
          let ReadyGuild(wire:, users: found) = guild_create.ready(body)
          #(
            [wire, ..out],
            list.fold(found, users, fn(users, entry) {
              dict.insert(users, entry.0, entry.1)
            }),
            [
              #(
                id.guild_id_to_int(guild),
                list.map(found, fn(entry) { entry.0 }),
              ),
              ..guild_members
            ],
          )
        }
      }
    })
  let seen =
    chronological
    |> list.map(fn(collected) {
      id.guild_id_to_int(guild_create.guild(collected))
    })
    |> set.from_list
  let missing =
    all_guilds
    |> list.filter(fn(guild) { !set.contains(seen, id.guild_id_to_int(guild)) })
    |> list.map(fn(guild) { unavailable_guild(guild, False) })
  #(list.append(list.reverse(wires), missing), users, guild_members)
}

pub fn user_decoder() -> Decoder(#(Int, RawJson)) {
  use fields <- decode.then(decode.dict(decode.string, payload.raw()))
  case guild_create.partial_user(dict.to_list(fields)) {
    Ok(found) -> decode.success(found)
    Error(Nil) -> decode.failure(#(0, raw_json.null()), "user id")
  }
}

const read_state_guild_channel_flag = 1

const read_state_thread_flag = 2

fn promoted_visible_channels(guilds: List(RawJson)) -> set.Set(Int) {
  list.flat_map(guilds, fn(guild) {
    raw_json.field(guild, "channels")
    |> result.try(raw_json.items)
    |> result.unwrap([])
    |> list.filter_map(fn(channel) {
      // `"thread_promotion": null` marks an ordinary channel, so require the
      // object form with a valid promotion id.
      use info <- result.try(raw_json.field(channel, "thread_promotion"))
      use _ <- result.try(
        raw_json.field(info, "promotion_id") |> result.try(raw_json.snowflake),
      )
      raw_json.field(channel, "id") |> result.try(raw_json.snowflake)
    })
  })
  |> set.from_list
}

fn rewrite_flags(
  row: BitArray,
  start: Int,
  end: Int,
  bits: Int,
) -> ReadStateRow {
  let bits =
    int.bitwise_or(
      int.bitwise_and(bits, int.bitwise_not(read_state_thread_flag)),
      read_state_guild_channel_flag,
    )
  case
    bit_array.slice(row, 0, start),
    bit_array.slice(row, end, bit_array.byte_size(row) - end)
  {
    Ok(head), Ok(tail) ->
      Replaced(<<head:bits, int.to_string(bits):utf8, tail:bits>>)
    _, _ -> Unchanged
  }
}

fn filter_read_states(
  value: RawJson,
  capable: Bool,
  promoted: set.Set(Int),
) -> RawJson {
  case capable && set.is_empty(promoted) {
    True -> value
    False ->
      case json_scan.array(raw_json.to_bits(value)) {
        Error(Nil) -> value
        Ok(rows) ->
          case filter_rows(rows, capable, promoted, False, False, []) {
            #(False, _) -> value
            #(True, pieces) ->
              [<<"[">>, ..list.reverse([<<"]">>, ..pieces])]
              |> bit_array.concat
              |> raw_json.wrap
          }
      }
  }
}

type ReadStateRow {
  Unchanged
  Stripped(head: BitArray, tail: BitArray)
  Replaced(row: BitArray)
  Dropped
}

fn filter_rows(
  rows: List(BitArray),
  capable: Bool,
  promoted: set.Set(Int),
  started: Bool,
  changed: Bool,
  pieces: List(BitArray),
) -> #(Bool, List(BitArray)) {
  case rows {
    [] -> #(changed, pieces)
    [row, ..rest] -> {
      let separated = case started {
        True -> [<<",">>, ..pieces]
        False -> pieces
      }
      case filter_read_state(row, capable, promoted) {
        Unchanged ->
          filter_rows(rest, capable, promoted, True, changed, [row, ..separated])
        Stripped(head:, tail:) ->
          filter_rows(rest, capable, promoted, True, True, [
            tail,
            head,
            ..separated
          ])
        Replaced(row) ->
          filter_rows(rest, capable, promoted, True, True, [row, ..separated])
        Dropped -> filter_rows(rest, capable, promoted, started, True, pieces)
      }
    }
  }
}

fn filter_read_state(
  row: BitArray,
  capable: Bool,
  promoted: set.Set(Int),
) -> ReadStateRow {
  case json_scan.locate(row, "flags") {
    Ok(json_scan.Found(value_start:, value_end:, cut_start:, cut_end:)) ->
      case read_flags(row, value_start, value_end) {
        Ok(bits) -> {
          let thread = int.bitwise_and(bits, read_state_thread_flag) != 0
          let is_promoted =
            raw_json.wrap(row)
            |> raw_json.field("id")
            |> result.try(raw_json.snowflake)
            |> result.map(set.contains(promoted, _))
            |> result.unwrap(False)
          case capable, thread, is_promoted {
            True, True, True -> rewrite_flags(row, value_start, value_end, bits)
            True, _, _ -> Unchanged
            False, True, False -> Dropped
            False, _, _ -> stripped(row, cut_start, cut_end)
          }
        }
        Error(Nil) if !capable -> stripped(row, cut_start, cut_end)
        Error(Nil) -> Unchanged
      }
    _ -> Unchanged
  }
}

fn read_flags(bytes: BitArray, start: Int, end: Int) -> Result(Int, Nil) {
  case bit_array.slice(bytes, start, end - start) {
    Ok(<<"-", digits:bytes>>) -> natural(digits, 0) |> result.map(int.negate)
    Ok(digits) -> natural(digits, 0)
    Error(Nil) -> Error(Nil)
  }
}

fn natural(digits: BitArray, value: Int) -> Result(Int, Nil) {
  case digits {
    <<digit, rest:bytes>> if digit >= 48 && digit <= 57 ->
      more_digits(rest, value * 10 + digit - 48)
    _ -> Error(Nil)
  }
}

fn more_digits(digits: BitArray, value: Int) -> Result(Int, Nil) {
  case digits {
    <<>> -> Ok(value)
    _ -> natural(digits, value)
  }
}

fn stripped(bytes: BitArray, cut_start: Int, cut_end: Int) -> ReadStateRow {
  let size = bit_array.byte_size(bytes)
  case
    bit_array.slice(bytes, 0, cut_start),
    bit_array.slice(bytes, cut_end, size - cut_end)
  {
    Ok(head), Ok(tail) -> Stripped(head:, tail:)
    _, _ -> Unchanged
  }
}

fn stage_fields() -> List(#(String, RawJson)) {
  [
    #("stage_channels", raw_json.from_json(json.bool(True))),
    #("stage_channels_everyone", raw_json.from_json(json.bool(True))),
  ]
}
