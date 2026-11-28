// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/cluster/relay
import fluxer_gateway/core/channel.{type Channel}
import fluxer_gateway/core/id.{type ChannelId, type GuildId}
import fluxer_gateway/core/json_tree.{type JsonTree}
import fluxer_gateway/core/permissions.{type Permissions}
import fluxer_gateway/core/raw_json.{type RawJson}
import fluxer_gateway/core/session.{type SessionRef}
import fluxer_gateway/guild/data
import fluxer_gateway/guild/data/decode as data_decode
import fluxer_gateway/guild/dispatch/event
import fluxer_gateway/guild/dispatch/filter
import fluxer_gateway/guild/dispatch/model
import fluxer_gateway/guild/dispatch/model_events
import fluxer_gateway/guild/dispatch/send
import fluxer_gateway/guild/dispatch/visibility
import fluxer_gateway/guild/push/dispatch as push_dispatch
import fluxer_gateway/guild/sessions
import fluxer_gateway/guild/sessions/entry
import fluxer_gateway/guild/state.{type GuildState} as guild_state
import fluxer_gateway/guild/state/channels
import fluxer_gateway/guild/threads as guild_threads
import fluxer_gateway/guild/visitors
import fluxer_gateway/guild/visitors/dispatch as visitor_dispatch
import fluxer_gateway/guild/visitors/snapshot as visitor_snapshot
import fluxer_gateway/guild/visitors/table as visitor_table
import fluxer_gateway/perms
import fluxer_gateway/perms/audience
import fluxer_gateway/perms/event as perm_event
import fluxer_gateway/push/rpc as push_rpc
import fluxer_gateway/session/replay_buffer
import fluxer_gateway/threads/access
import fluxer_gateway/threads/rows
import fluxer_gateway/threads/store
import fluxer_gateway/threads/thread
import fluxer_gateway/util/decode as edge
import fluxer_gateway/util/iso8601
import gleam/dynamic.{type Dynamic}
import gleam/int
import gleam/json.{type Json}
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/set.{type Set}
import gleam/string

pub const operation = "THREAD_PROMOTE"

pub const dispatch = "THREAD_PROMOTED"

pub fn reserved(event: String) -> Bool {
  event == operation || event == dispatch
}

pub opaque type Promotion {
  Promotion(
    guild: GuildId,
    channel: Channel,
    channel_raw: Dynamic,
    promotion_id: Int,
    source: Source,
    parent_update: Option(Option(Int)),
  )
}

type Source {
  Source(parent: ChannelId, kind: Int, wire: JsonTree, members: Set(Int))
}

pub type Failure {
  Invalid
  Conflict
  Retry
}

pub type Outcome {
  AlreadyApplied(id: Int)
  Applied(id: Int, deliver: fn(GuildState) -> GuildState)
}

pub fn decode(raw: Dynamic) -> Result(Promotion, Nil) {
  let payload = json_tree.from_term(raw)
  use guild_int <- result.try(snowflake_field(payload, "guild_id"))
  use guild <- result.try(id.guild_id(guild_int) |> result.replace_error(Nil))
  use channel_id <- result.try(snowflake_field(payload, "channel_id"))
  use promotion_id <- result.try(snowflake_field(payload, "promotion_id"))
  use source <- result.try(json_tree.field(payload, "source"))
  use source <- result.try(decode_source(source, channel_id))
  use wire <- result.try(json_tree.field(payload, "channel"))
  use _ <- result.try(validate_channel(
    wire,
    guild_int,
    channel_id,
    promotion_id,
  ))
  use channel_raw <- result.try(
    edge.decode_json(raw_json.to_bits(json_tree.to_raw(wire))),
  )
  use channel <- result.try(
    data_decode.decode_channel(channel_raw) |> result.replace_error(Nil),
  )
  use parent_update <- result.try(decode_parent_update(
    payload,
    guild_int,
    source.parent,
  ))
  Ok(Promotion(
    guild:,
    channel:,
    channel_raw:,
    promotion_id:,
    source:,
    parent_update:,
  ))
}

fn decode_source(wire: JsonTree, target: Int) -> Result(Source, Nil) {
  use parent <- result.try(snowflake_field(wire, "parent_id"))
  use _ <- result.try(require(parent != target))
  use parent <- result.try(id.channel_id(parent) |> result.replace_error(Nil))
  use _ <- result.try(nullable_field(wire, "parent_message_id", snowflake))
  use kind <- result.try(
    json_tree.field(wire, "thread_type") |> result.try(json_tree.int),
  )
  use _ <- result.try(require(kind == 10 || kind == 11 || kind == 12))
  use _ <- result.try(
    list.try_map(["parent_name", "thread_name"], fn(key) {
      optional_field(wire, key, nullable(_, json_tree.string))
    }),
  )
  use _ <- result.try(
    optional_field(wire, "promoter_id", nullable(_, snowflake)),
  )
  use _ <- result.try(
    optional_field(wire, "lineage", fn(value) {
      use entries <- result.try(json_tree.items(value))
      list.try_map(entries, fn(entry) {
        use _ <- result.try(keys_match(entry, ["channel_id", "name"]))
        use _ <- result.try(snowflake_field(entry, "channel_id"))
        json_tree.field(entry, "name") |> result.try(json_tree.string)
      })
    }),
  )
  use members <- result.try(
    json_tree.field(wire, "member_ids") |> result.try(json_tree.items),
  )
  use _ <- result.try(require(list.length(members) <= 1000))
  use members <- result.try(list.try_map(members, snowflake))
  use fields <- result.try(json_tree.fields(wire))
  let wire =
    json_tree.Object(
      list.filter(fields, fn(field) {
        list.contains(
          [
            "parent_id", "parent_message_id", "thread_type", "parent_name",
            "thread_name", "promoter_id", "lineage",
          ],
          field.0,
        )
      }),
    )
  Ok(Source(parent:, kind:, wire:, members: set.from_list(members)))
}

fn validate_channel(
  wire: JsonTree,
  guild: Int,
  target: Int,
  promotion: Int,
) -> Result(Nil, Nil) {
  use _ <- result.try(matches(wire, "id", target))
  use _ <- result.try(matches(wire, "guild_id", guild))
  use kind <- result.try(
    json_tree.field(wire, "type") |> result.try(json_tree.int),
  )
  use _ <- result.try(require(kind == 0))
  use category <- result.try(nullable_field(wire, "parent_id", snowflake))
  use _ <- result.try(require(category != Some(target)))
  use _ <- result.try(
    json_tree.field(wire, "name") |> result.try(json_tree.string),
  )
  use _ <- result.try(
    json_tree.field(wire, "position") |> result.try(json_tree.int),
  )
  use _ <- result.try(nullable_field(wire, "last_message_id", snowflake))
  use _ <- result.try(optional_field(wire, "nsfw", nullable(_, json_tree.bool)))
  use _ <- result.try(
    optional_field(wire, "nsfw_override", nullable(_, json_tree.bool)),
  )
  use fields <- result.try(json_tree.fields(wire))
  use _ <- result.try(require(
    !list.any(fields, fn(field) {
      list.contains(
        [
          "thread_promotion_source", "thread_metadata", "member",
          "message_count", "member_count", "total_message_sent",
          "_fluxer_thread", "_fluxer_member_ids",
        ],
        field.0,
      )
    }),
  ))
  use info <- result.try(json_tree.field(wire, "thread_promotion"))
  use _ <- result.try(
    keys_match(info, ["promotion_id", "starter_message_id", "promoted_at"]),
  )
  use _ <- result.try(matches(info, "promotion_id", promotion))
  use _ <- result.try(nullable_field(info, "starter_message_id", snowflake))
  use _ <- result.try(
    json_tree.field(info, "promoted_at")
    |> result.try(json_tree.string)
    |> result.try(iso8601.parse_ms),
  )
  use overwrites <- result.try(
    json_tree.field(wire, "permission_overwrites")
    |> result.try(json_tree.items),
  )
  use targets <- result.try(list.try_map(overwrites, overwrite_target))
  use _ <- result.try(require(
    list.length(list.unique(targets)) == list.length(targets),
  ))
  Ok(Nil)
}

fn overwrite_target(wire: JsonTree) -> Result(Int, Nil) {
  use target <- result.try(snowflake_field(wire, "id"))
  use kind <- result.try(
    json_tree.field(wire, "type") |> result.try(json_tree.int),
  )
  use _ <- result.try(require(kind == 0 || kind == 1))
  use _ <- result.try(permission_bits(wire, "allow"))
  use _ <- result.try(permission_bits(wire, "deny"))
  Ok(target)
}

fn permission_bits(wire: JsonTree, field: String) -> Result(Nil, Nil) {
  use text <- result.try(
    json_tree.field(wire, field) |> result.try(json_tree.string),
  )
  use bits <- result.try(int.parse(text))
  require(
    bits >= 0
    && bits <= 18_446_744_073_709_551_615
    && int.to_string(bits) == text,
  )
}

fn decode_parent_update(
  payload: JsonTree,
  guild: Int,
  parent: ChannelId,
) -> Result(Option(Option(Int)), Nil) {
  optional_field(
    payload,
    "source_parent_update",
    nullable(_, fn(wire) {
      use _ <- result.try(
        keys_match(wire, ["id", "guild_id", "last_message_id"]),
      )
      use _ <- result.try(matches(wire, "id", id.channel_id_to_int(parent)))
      use _ <- result.try(matches(wire, "guild_id", guild))
      nullable_field(wire, "last_message_id", snowflake)
    }),
  )
  |> result.map(option.flatten)
}

fn optional_field(
  wire: JsonTree,
  field: String,
  decode: fn(JsonTree) -> Result(a, Nil),
) -> Result(Option(a), Nil) {
  case json_tree.field(wire, field) {
    Ok(value) -> decode(value) |> result.map(Some)
    Error(Nil) -> Ok(None)
  }
}

fn nullable_field(
  wire: JsonTree,
  field: String,
  decode: fn(JsonTree) -> Result(a, Nil),
) -> Result(Option(a), Nil) {
  use value <- result.try(json_tree.field(wire, field))
  nullable(value, decode)
}

fn nullable(
  wire: JsonTree,
  decode: fn(JsonTree) -> Result(a, Nil),
) -> Result(Option(a), Nil) {
  case json_tree.expand(wire) {
    Ok(json_tree.Null) -> Ok(None)
    _ -> decode(wire) |> result.map(Some)
  }
}

fn snowflake(wire: JsonTree) -> Result(Int, Nil) {
  json_tree.string(wire) |> result.try(id.parse)
}

fn snowflake_field(wire: JsonTree, key: String) -> Result(Int, Nil) {
  json_tree.field(wire, key) |> result.try(snowflake)
}

fn matches(wire: JsonTree, key: String, expected: Int) -> Result(Nil, Nil) {
  require(snowflake_field(wire, key) == Ok(expected))
}

fn keys_match(wire: JsonTree, keys: List(String)) -> Result(Nil, Nil) {
  use fields <- result.try(json_tree.fields(wire))
  require(
    list.length(fields) == list.length(keys)
    && list.all(keys, fn(key) { list.any(fields, fn(field) { field.0 == key }) }),
  )
}

fn require(value: Bool) -> Result(Nil, Nil) {
  case value {
    True -> Ok(Nil)
    False -> Error(Nil)
  }
}

pub fn apply(
  state: GuildState,
  raw: Dynamic,
) -> #(GuildState, Result(Outcome, Failure)) {
  let guild = guild_state.guild_id(state)
  case decode(raw) {
    Ok(command) if command.guild == guild -> apply_decoded(state, command)
    _ -> #(state, Error(Invalid))
  }
}

fn apply_decoded(
  state: GuildState,
  command: Promotion,
) -> #(GuildState, Result(Outcome, Failure)) {
  let target = channel.id(command.channel)
  let key = id.channel_id_to_int(target)
  let threads = guild_state.threads(state)
  let guild_data = guild_state.guild_data(state)
  let retired = store.is_retired(threads, key)
  case store.promotion_id(threads, key), data.find_channel(guild_data, target) {
    Some(previous), _ if previous == command.promotion_id -> #(
      state,
      Ok(AlreadyApplied(previous)),
    )
    Some(_), _ | _, Some(_) -> #(state, Error(Conflict))
    None, None if !retired ->
      case valid_location(state, command) {
        True -> commit(state, command, target, key)
        False -> #(state, Error(Invalid))
      }
    None, None -> #(state, Error(Conflict))
  }
}

fn valid_location(state: GuildState, command: Promotion) -> Bool {
  let guild_data = guild_state.guild_data(state)
  let parent = data.find_channel(guild_data, command.source.parent)
  let category = case channel.parent(command.channel) {
    None -> True
    Some(category) ->
      data.find_channel(guild_data, category)
      |> option.map(fn(row) { channel.kind(row) == channel.Category })
      |> option.unwrap(False)
  }
  let source_matches = case
    store.thread(guild_state.threads(state), channel.id(command.channel))
  {
    Some(row) ->
      thread.parent(row) == Some(command.source.parent)
      && channel.kind_to_int(thread.kind(row)) == command.source.kind
    None -> True
  }
  category && option.is_some(parent) && source_matches
}

fn commit(
  before: GuildState,
  command: Promotion,
  target: ChannelId,
  key: Int,
) -> #(GuildState, Result(Outcome, Failure)) {
  let threads = guild_state.threads(before)
  let previous_visitors = visitor_table.visitors(visitors.visitors(before))
  let roster = case
    rows.has_thread(store.rows(threads), key),
    store.is_loading(threads)
  {
    True, False -> set.from_list(rows.member_ids(store.rows(threads), key))
    _, _ -> command.source.members
  }
  let candidates = sessions.entries(guild_state.sessions(before))
  let ctx = guild_state.thread_context(before)
  let old =
    list.map(candidates, fn(found) {
      let visible =
        access.source_permissions(
          ctx,
          entry.user(found),
          Some(command.source.parent),
          command.source.kind == 12,
          set.contains(roster, entry.user_int(found)),
        )
        |> permissions.has(permissions.ViewChannel)
      #(found, visible)
    })
  let guild_data =
    channels.upsert_created(guild_state.guild_data(before), command.channel)
  let guild_data = case command.parent_update {
    Some(last) ->
      channels.set_last_message(guild_data, command.source.parent, last)
    None -> guild_data
  }
  let staged = guild_state.set_guild_data(before, guild_data)
  let #(state, effects) =
    model.apply_perms(staged, operation, [
      perm_event.channel_upsert(command.channel, perm_event.Created),
      model_events.order(staged),
    ])
  let state =
    guild_state.set_threads(
      state,
      store.retire(threads, key, command.promotion_id),
    )
  let state =
    guild_state.set_push(
      state,
      push_dispatch.apply_info(
        guild_state.push(state),
        "CHANNEL_CREATE",
        command.channel_raw,
      ),
    )
  let #(state, list_dispatches) =
    model.apply_member_list(state, [], option.map(effects, perms.delta))
  case guild_state.repair(state) {
    guild_state.Unrepairable -> #(state, Error(Retry))
    _ -> {
      let deliveries = {
        use #(state, audience) <- result.try(filter.in_audience_checked(
          state,
          target,
          audience.View,
          candidates,
        ))
        let visible = set.from_list(list.map(audience, entry.key))
        use deliveries <- result.map(member_deliveries(
          state,
          command,
          target,
          old,
          visible,
        ))
        #(state, deliveries)
      }
      case deliveries {
        Error(_) -> #(guild_state.mark_unrepairable(state), Error(Retry))
        Ok(#(state, deliveries)) -> {
          let deliver = fn(state) {
            set.union(roster, command.source.members)
            |> set.to_list
            |> list.each(fn(user) {
              push_rpc.sync_local(push_rpc.SyncRequest(
                user,
                id.guild_id_to_int(command.guild),
              ))
            })
            let state = case effects {
              Some(effects) ->
                visibility.dispatch(
                  before,
                  state,
                  "CHANNEL_CREATE",
                  command.channel_raw,
                  effects,
                )
              None -> state
            }
            let state = visitors.refresh_views(state)
            list.each(deliveries, fn(delivery) {
              relay.send([delivery.0], delivery.1)
            })
            list.each(previous_visitors, visitor_delivery(
              state,
              command,
              key,
              _,
            ))
            case model.member_list_updates_enabled(state) {
              True -> send.list_dispatches(state, list_dispatches)
              False -> Nil
            }
            parent_activity(state, command)
          }
          #(state, Ok(Applied(command.promotion_id, deliver)))
        }
      }
    }
  }
}

fn parent_activity(state: GuildState, command: Promotion) -> GuildState {
  let guild_data = guild_state.guild_data(state)
  case
    command.parent_update,
    data.find_channel(guild_data, command.source.parent)
  {
    Some(_), Some(row) -> {
      let payload = json_tree.from_raw(data.channel_wire(guild_data, row))
      let #(state, recipients) =
        filter.in_audience(
          state,
          command.source.parent,
          audience.View,
          sessions.entries(guild_state.sessions(state)),
        )
      let recipients =
        list.filter(recipients, fn(found) {
          !guild_state.is_unavailable_for(state, entry.user(found))
          && {
            !channel.is_thread_only_kind(channel.kind(row))
            || entry.is_bot(found)
            || entry.flags(found).channel_threads
          }
        })
      guild_threads.variants(state, "CHANNEL_UPDATE", payload, recipients)
      |> list.each(fn(group) {
        send.standard(state, group.0, "CHANNEL_UPDATE", group.1)
      })
      visitor_dispatch.after(state, guild_data, "CHANNEL_UPDATE", payload)
    }
    _, _ -> state
  }
}

fn member_deliveries(
  state: GuildState,
  command: Promotion,
  target: ChannelId,
  old: List(#(entry.Entry, Bool)),
  visible: Set(String),
) -> Result(List(#(SessionRef, session.SessionInbox)), perms.PermsError) {
  let reader = guild_state.perms_reader(state)
  use deliveries <- result.map(
    list.try_map(old, fn(pair) {
      let #(found, had_access) = pair
      let user = entry.user(found)
      use destination <- result.try(perms.permissions(
        reader,
        user,
        perms.ChannelScope(target),
      ))
      use parent <- result.map(perms.permissions(
        reader,
        user,
        perms.ChannelScope(command.source.parent),
      ))
      case guild_state.is_unavailable_for(state, user) {
        True -> None
        False -> {
          let flags = entry.flags(found)
          transition(
            command,
            entry.ref(found),
            flags.thread_promotion,
            flags.channel_threads || entry.is_bot(found),
            had_access,
            set.contains(visible, entry.key(found)),
            permissions.has(destination, permissions.ReadMessageHistory),
            source_for(command.source, parent),
            channel.raw(command.channel),
          )
        }
      }
    }),
  )
  option.values(deliveries)
}

fn source_for(source: Source, parent: Permissions) -> Option(JsonTree) {
  case permissions.has(parent, permissions.ViewChannel) {
    False -> None
    True ->
      Some(redact_starter(
        source.wire,
        permissions.has(parent, permissions.ReadMessageHistory),
      ))
  }
}

fn redact_starter(source: JsonTree, readable: Bool) -> JsonTree {
  case readable {
    True -> source
    False ->
      json_tree.set(source, "parent_message_id", json_tree.Null)
      |> result.unwrap(source)
  }
}

fn visitor_delivery(
  state: GuildState,
  command: Promotion,
  key: Int,
  previous: visitor_table.Visitor,
) -> Nil {
  case
    visitor_table.get(visitors.visitors(state), visitor_table.key(previous))
  {
    Some(visitor) -> deliver_visitor(state, command, key, previous, visitor)
    None -> Nil
  }
}

fn deliver_visitor(
  state: GuildState,
  command: Promotion,
  key: Int,
  previous: visitor_table.Visitor,
  visitor: visitor_table.Visitor,
) -> Nil {
  let parent = id.channel_id_to_int(command.source.parent)
  let old =
    visitor_snapshot.thread_visible(
      previous,
      Some(command.source.kind),
      Some(parent),
    )
  let visible = visitor_snapshot.in_view(visitor, key)
  let parent_visible = visitor_snapshot.in_view(visitor, parent)
  let grants =
    perms.visitor_channels(guild_state.perms_reader(state), visitor.adult)
    |> result.unwrap([])
  let source = case parent_visible {
    True ->
      Some(redact_starter(
        command.source.wire,
        visitor_history(grants, command.source.parent),
      ))
    False -> None
  }
  let wire =
    channel.raw(command.channel)
    |> json_tree.from_raw
    |> visitor_snapshot.strip_channel
    |> json_tree.to_raw
  case
    transition(
      command,
      visitor.ref,
      visitor.thread_promotion,
      visitor.thread_viewer,
      old,
      visible,
      visitor_history(grants, channel.id(command.channel)),
      source,
      wire,
    )
  {
    Some(#(ref, message)) -> relay.send([ref], message)
    None -> Nil
  }
}

fn visitor_history(
  grants: List(#(ChannelId, Permissions)),
  target: ChannelId,
) -> Bool {
  case list.key_find(grants, target) {
    Ok(bits) -> permissions.has(bits, permissions.ReadMessageHistory)
    Error(Nil) -> False
  }
}

fn transition(
  command: Promotion,
  ref: SessionRef,
  capable: Bool,
  threads: Bool,
  old: Bool,
  visible: Bool,
  history: Bool,
  source: Option(JsonTree),
  wire: RawJson,
) -> Option(#(SessionRef, session.SessionInbox)) {
  let channel = channel.id(command.channel)
  let target = id.channel_id_to_int(channel)
  let common = [
    #("guild_id", id.guild_json(command.guild)),
    #("channel_id", id.json(target)),
    #("promotion_id", id.json(command.promotion_id)),
  ]
  let event = case capable, threads, old, visible {
    True, _, _, True -> {
      let source = case source {
        Some(source) -> [#("source", json_tree.to_json(source))]
        None -> []
      }
      Some(#(
        dispatch,
        object(list.append(
          [
            #("action", json.string("upsert")),
            #("channel", raw_json.to_json(wire)),
            ..common
          ],
          source,
        )),
      ))
    }
    True, _, True, False ->
      Some(#(
        dispatch,
        object([#("action", json.string("remove_thread_view")), ..common]),
      ))
    False, True, True, True -> None
    False, _, _, True -> Some(#("CHANNEL_CREATE", wire))
    False, True, True, False ->
      Some(#(
        "THREAD_DELETE",
        object([
          #("id", id.json(target)),
          #("guild_id", id.guild_json(command.guild)),
          #("parent_id", id.json(id.channel_id_to_int(command.source.parent))),
          #("type", json.int(command.source.kind)),
        ]),
      ))
    _, _, _, False -> None
  }
  case event, capable, threads, old, visible {
    None, False, True, True, True ->
      Some(#(
        ref,
        session.PromotionTransition(command.guild, channel, True, None),
      ))
    Some(event), _, _, _, _ ->
      Some(#(
        ref,
        session.PromotionTransition(
          command.guild,
          channel,
          !visible || !history,
          Some(event),
        ),
      ))
    _, _, _, _, _ -> None
  }
}

fn object(fields: List(#(String, Json))) -> RawJson {
  raw_json.from_json(json.object(fields))
}

/// Check replay against the actor's committed guild data and ACL revision.
pub fn replay_safe(
  state: GuildState,
  ref: SessionRef,
  frames: List(replay_buffer.Entry),
) -> Bool {
  let guild = id.guild_id_to_int(guild_state.guild_id(state))
  let visitor =
    visitor_table.get(
      visitors.visitors(state),
      session.session_id_to_string(ref.id),
    )
  let #(_, safe) =
    list.fold(list.reverse(frames), #(set.new(), True), fn(acc, frame) {
      let #(upserts, safe) = acc
      case safe, replay_buffer.scope(frame) {
        False, _ -> acc
        True, Some(scope) if scope.guild == guild ->
          case id.channel_id(scope.channel) {
            Error(_) -> #(upserts, False)
            Ok(target) ->
              replay_frame(state, ref, visitor, frame, scope, target, upserts)
          }
        _, _ -> #(upserts, False)
      }
    })
  safe
}

fn replay_frame(
  state: GuildState,
  ref: SessionRef,
  visitor: Option(visitor_table.Visitor),
  frame: replay_buffer.Entry,
  scope: replay_buffer.Scope,
  target: ChannelId,
  upserts: Set(Int),
) -> #(Set(Int), Bool) {
  let threads = guild_state.threads(state)
  let ctx = guild_state.thread_context(state)
  let promoted = store.promotion_id(threads, scope.channel)
  let wire = json_tree.from_raw(frame.payload)
  case promoted, scope.kind {
    Some(promotion_id), replay_buffer.PromotionFrame ->
      case json_tree.field(wire, "action") |> result.try(json_tree.string) {
        Ok("remove_thread_view") -> #(
          upserts,
          matches(wire, "promotion_id", promotion_id) == Ok(Nil),
        )
        Ok("upsert") -> {
          let safe =
            matches(wire, "promotion_id", promotion_id) == Ok(Nil)
            && current_access(state, ref, visitor, target, False)
            && replay_source_safe(state, ref, visitor, wire)
          #(set.insert(upserts, scope.channel), safe)
        }
        _ -> #(upserts, False)
      }
    None, replay_buffer.PromotionFrame -> #(upserts, False)
    Some(_), replay_buffer.RegularFrame -> #(
      upserts,
      current_access(state, ref, visitor, target, is_message(frame.event)),
    )
    Some(_), _ ->
      case frame.event {
        "THREAD_DELETE" -> #(upserts, True)
        _ -> #(
          upserts,
          set.contains(upserts, scope.channel)
            && current_access(state, ref, visitor, target, True)
            && replay_source_safe(state, ref, visitor, wire),
        )
      }
    None, _ ->
      case store.thread(threads, target) {
        Some(thread) -> {
          let bits = access.thread_permissions(threads, ctx, ref.user, thread)
          let message = case is_message(frame.event) {
            True -> event.message_id(wire)
            False -> None
          }
          let visible = case visitor {
            Some(visitor) ->
              visitor_snapshot.channel_visible(state, visitor, scope.channel)
              && !is_message(frame.event)
            None ->
              permissions.has(bits, permissions.ViewChannel)
              && access.message_readable(bits, message, ctx.history_cutoff_ms)
          }
          #(upserts, visible && replay_source_safe(state, ref, visitor, wire))
        }
        None -> #(
          upserts,
          scope.kind != replay_buffer.ThreadFrame
            || frame.event == "THREAD_DELETE",
        )
      }
  }
}

fn is_message(event: String) -> Bool {
  string.starts_with(event, "MESSAGE_")
}

fn replay_source_safe(
  state: GuildState,
  ref: SessionRef,
  visitor: Option(visitor_table.Visitor),
  wire: JsonTree,
) -> Bool {
  case json_tree.field(wire, "source") {
    Ok(source) -> source_access(state, ref, visitor, source)
    Error(Nil) ->
      case json_tree.field(wire, "message_reference") {
        Ok(reference) ->
          case
            json_tree.snowflake_field(reference, "channel_id")
            |> result.try(fn(key) {
              id.channel_id(key) |> result.replace_error(Nil)
            })
          {
            Ok(parent) -> current_access(state, ref, visitor, parent, True)
            Error(Nil) -> False
          }
        Error(Nil) ->
          case
            json_tree.field(wire, "parent_message_id")
            |> result.try(json_tree.expand)
          {
            Ok(json_tree.Null) | Error(Nil) -> True
            _ -> source_access(state, ref, visitor, wire)
          }
      }
  }
}

fn source_access(
  state: GuildState,
  ref: SessionRef,
  visitor: Option(visitor_table.Visitor),
  source: JsonTree,
) -> Bool {
  case
    snowflake_field(source, "parent_id")
    |> result.try(fn(key) { id.channel_id(key) |> result.replace_error(Nil) })
  {
    Ok(parent) -> {
      let history = snowflake_field(source, "parent_message_id") |> result.is_ok
      current_access(state, ref, visitor, parent, history)
    }
    Error(Nil) -> False
  }
}

fn current_access(
  state: GuildState,
  ref: SessionRef,
  visitor: Option(visitor_table.Visitor),
  target: ChannelId,
  history: Bool,
) -> Bool {
  case visitor {
    Some(visitor) ->
      visitor_snapshot.in_view(visitor, id.channel_id_to_int(target))
      && {
        !history
        || visitor_history(
          perms.visitor_channels(guild_state.perms_reader(state), visitor.adult)
            |> result.unwrap([]),
          target,
        )
      }
    None -> {
      let reader = guild_state.perms_reader(state)
      let exists = data.has_channel(guild_state.guild_data(state), target)
      case
        exists,
        perms.can_view(reader, ref.user, target),
        perms.permissions(reader, ref.user, perms.ChannelScope(target))
      {
        True, Ok(True), Ok(bits) ->
          !history || permissions.has(bits, permissions.ReadMessageHistory)
        _, _, _ -> False
      }
    }
  }
}
