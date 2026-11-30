// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/cluster/relay
import fluxer_gateway/core/channel.{type Channel}
import fluxer_gateway/core/id.{type ChannelId, type GuildId}
import fluxer_gateway/core/json_tree.{type JsonTree}
import fluxer_gateway/core/permissions.{type Permissions}
import fluxer_gateway/core/raw_json.{type RawJson}
import fluxer_gateway/core/session.{type SessionRef}
import fluxer_gateway/core/thread_promotion
import fluxer_gateway/guild/data
import fluxer_gateway/guild/data/decode as data_decode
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
import fluxer_gateway/member_list/effects as member_list_effects
import fluxer_gateway/perms
import fluxer_gateway/perms/audience
import fluxer_gateway/perms/event as perm_event
import fluxer_gateway/push/rpc as push_rpc
import fluxer_gateway/session/replay_buffer
import fluxer_gateway/threads/access
import fluxer_gateway/threads/payload as thread_payload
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

pub const operation = thread_promotion.operation

pub const dispatch = thread_promotion.dispatch

pub fn reserved(event: String) -> Bool {
  thread_promotion.reserved(event)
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
  use _ <- result.try(require(
    list.length(members) <= thread_promotion.max_thread_members,
  ))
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
  case store.promotion_id(threads, key), data.find_channel(guild_data, target) {
    // A reload or CHANNEL_CREATE already loaded the committed channel, but no
    // session saw the transition yet: deliver it now instead of acknowledging.
    Some(previous), Some(_) if previous == command.promotion_id ->
      case store.is_pending(threads, key) {
        True -> commit(state, command, target, key, Seeded)
        False -> #(state, Ok(AlreadyApplied(previous)))
      }
    Some(previous), None if previous == command.promotion_id -> #(
      state,
      Ok(AlreadyApplied(previous)),
    )
    Some(_), _ | _, Some(_) -> #(state, Error(Conflict))
    None, None ->
      case valid_location(state, command) {
        True -> commit(state, command, target, key, Fresh)
        False -> #(state, Error(Invalid))
      }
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

/// Whether the committed channel still has to be added to the guild model
/// (`Fresh`) or was already loaded from the database by a reload (`Seeded`).
type Mode {
  Fresh
  Seeded
}

fn commit(
  before: GuildState,
  command: Promotion,
  target: ChannelId,
  key: Int,
  mode: Mode,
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
  let #(state, effects, list_dispatches) = case mode {
    Fresh -> stage(before, command)
    Seeded -> #(before, None, [])
  }
  let state =
    guild_state.set_threads(
      state,
      store.retire(guild_state.threads(state), key, command.promotion_id),
    )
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
            push_rpc.sync_cluster(push_rpc.SyncBatch(
              guild: id.guild_id_to_int(command.guild),
              users: set.to_list(set.union(roster, command.source.members)),
            ))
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
            let grants = visitor_grants(state)
            list.each(previous_visitors, visitor_delivery(
              state,
              command,
              key,
              grants,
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

/// Add the promoted channel to the guild model. A failed incremental perms
/// apply falls back to a rebuild whose member-list dispatches are returned,
/// not sent, so nothing reaches sessions before the cutover is delivered.
fn stage(
  before: GuildState,
  command: Promotion,
) -> #(
  GuildState,
  Option(perm_event.Effects),
  List(member_list_effects.Dispatch),
) {
  let guild_data =
    channels.upsert_created(guild_state.guild_data(before), command.channel)
  let guild_data = case command.parent_update {
    Some(last) ->
      channels.set_last_message(guild_data, command.source.parent, last)
    None -> guild_data
  }
  let staged = guild_state.set_guild_data(before, guild_data)
  let #(state, effects, rebuilt) =
    model.apply_perms_deferred(staged, operation, [
      perm_event.channel_upsert(command.channel, perm_event.Created),
      model_events.order(staged),
    ])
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
  #(state, effects, list.append(rebuilt, list_dispatches))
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
  let wire = channel.raw(command.channel)
  let masked = mask_channel(wire)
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
          let threads = flags.channel_threads || entry.is_bot(found)
          transition(
            command,
            entry.ref(found),
            flags.thread_promotion,
            threads,
            had_access,
            set.contains(visible, entry.key(found)),
            permissions.has(destination, permissions.ReadMessageHistory),
            source_for(command.source, parent),
            case threads {
              True -> wire
              False -> masked
            },
          )
        }
      }
    }),
  )
  option.values(deliveries)
}

/// Clients without channel threads never see thread permission bits or thread
/// surface keys, the same masking every other CHANNEL_CREATE path applies.
fn mask_channel(wire: RawJson) -> RawJson {
  wire
  |> json_tree.from_raw
  |> thread_payload.mask_channel_tree
  |> json_tree.to_raw
}

fn source_for(source: Source, parent: Permissions) -> Option(JsonTree) {
  case permissions.has(parent, permissions.ViewChannel) {
    False -> None
    True ->
      redact_starter(
        source.wire,
        permissions.has(parent, permissions.ReadMessageHistory),
      )
  }
}

/// Fails closed: a source that cannot be redacted is dropped, never sent.
fn redact_starter(source: JsonTree, readable: Bool) -> Option(JsonTree) {
  case readable, source {
    True, _ -> Some(source)
    False, json_tree.Object(fields) ->
      Some(
        json_tree.Object(list.key_set(
          fields,
          "parent_message_id",
          json_tree.Null,
        )),
      )
    False, _ -> None
  }
}

/// Visitor channel grants keyed by the visitor's adult flag, computed once per
/// promotion instead of once per visitor.
type VisitorGrants {
  VisitorGrants(
    adult: List(#(ChannelId, Permissions)),
    minor: List(#(ChannelId, Permissions)),
  )
}

fn visitor_grants(state: GuildState) -> VisitorGrants {
  let reader = guild_state.perms_reader(state)
  VisitorGrants(
    adult: perms.visitor_channels(reader, True) |> result.unwrap([]),
    minor: perms.visitor_channels(reader, False) |> result.unwrap([]),
  )
}

fn grants_for(
  grants: VisitorGrants,
  visitor: visitor_table.Visitor,
) -> List(#(ChannelId, Permissions)) {
  case visitor.adult {
    True -> grants.adult
    False -> grants.minor
  }
}

fn visitor_delivery(
  state: GuildState,
  command: Promotion,
  key: Int,
  grants: VisitorGrants,
  previous: visitor_table.Visitor,
) -> Nil {
  case
    visitor_table.get(visitors.visitors(state), visitor_table.key(previous))
  {
    Some(visitor) ->
      deliver_visitor(
        state,
        command,
        key,
        grants_for(grants, visitor),
        previous,
        visitor,
      )
    None -> Nil
  }
}

fn deliver_visitor(
  state: GuildState,
  command: Promotion,
  key: Int,
  grants: List(#(ChannelId, Permissions)),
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
  let source = case parent_visible {
    True ->
      redact_starter(
        command.source.wire,
        visitor_history(grants, command.source.parent),
      )
    False -> None
  }
  let wire =
    channel.raw(command.channel)
    |> json_tree.from_raw
    |> visitor_wire(visitor, _)
    |> json_tree.to_raw
  // Members learn about newly visible ancestors (a category) from
  // visibility.dispatch; visitors get them here, ahead of the transition.
  set.difference(visitor.view, previous.view)
  |> set.delete(key)
  |> set.to_list
  |> list.each(fn(gained) { visitor_channel_create(state, visitor, gained) })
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

fn visitor_wire(visitor: visitor_table.Visitor, wire: JsonTree) -> JsonTree {
  let stripped = visitor_snapshot.strip_channel(wire)
  case visitor.thread_viewer {
    True -> stripped
    False -> thread_payload.mask_channel_tree(stripped)
  }
}

fn visitor_channel_create(
  state: GuildState,
  visitor: visitor_table.Visitor,
  gained: Int,
) -> Nil {
  let guild_data = guild_state.guild_data(state)
  case
    id.channel_id(gained)
    |> option.from_result
    |> option.then(data.find_channel(guild_data, _))
  {
    Some(row) -> {
      let wire =
        json_tree.Raw(data.channel_wire(guild_data, row))
        |> json_tree.set(
          "guild_id",
          json_tree.Raw(guild_state.guild_id_json(state)),
        )
        |> result.unwrap(json_tree.Raw(data.channel_wire(guild_data, row)))
        |> visitor_wire(visitor, _)
      relay.send([visitor.ref], send.message(state, "CHANNEL_CREATE", wire))
    }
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

/// Check replay facts against the actor's committed guild data and ACLs.
///
/// Only promotion invariants are enforced here: frames for channels this guild
/// never promoted are ordinary traffic and always replay, whatever happened to
/// the thread since (archived, deleted, or a store that is still loading).
pub fn replay_safe(
  state: GuildState,
  ref: SessionRef,
  facts: List(replay_buffer.Fact),
) -> Bool {
  let viewer = replay_viewer(state, ref)
  let #(_, safe) =
    list.fold(list.reverse(facts), #(set.new(), True), fn(acc, fact) {
      let #(upserts, safe) = acc
      case safe, id.channel_id(fact.channel) {
        False, _ -> acc
        True, Error(_) -> #(upserts, False)
        True, Ok(target) -> replay_frame(state, viewer, fact, target, upserts)
      }
    })
  safe
}

type Viewer {
  Member(ref: SessionRef)
  Visiting(
    visitor: visitor_table.Visitor,
    grants: List(#(ChannelId, Permissions)),
  )
}

fn replay_viewer(state: GuildState, ref: SessionRef) -> Viewer {
  case
    visitor_table.get(
      visitors.visitors(state),
      session.session_id_to_string(ref.id),
    )
  {
    Some(visitor) ->
      Visiting(
        visitor:,
        grants: perms.visitor_channels(
          guild_state.perms_reader(state),
          visitor.adult,
        )
          |> result.unwrap([]),
      )
    None -> Member(ref)
  }
}

fn replay_frame(
  state: GuildState,
  viewer: Viewer,
  fact: replay_buffer.Fact,
  target: ChannelId,
  upserts: Set(Int),
) -> #(Set(Int), Bool) {
  let promoted = store.promotion_id(guild_state.threads(state), fact.channel)
  case promoted, fact.kind {
    Some(promotion_id), replay_buffer.PromotionFrame ->
      case fact.action {
        Some("remove_thread_view") -> #(
          upserts,
          fact.promotion == Some(promotion_id),
        )
        Some("upsert") -> #(
          set.insert(upserts, fact.channel),
          fact.promotion == Some(promotion_id)
            && current_access(state, viewer, target, False)
            && references_safe(state, viewer, fact),
        )
        _ -> #(upserts, False)
      }
    None, replay_buffer.PromotionFrame -> #(upserts, False)
    Some(_), replay_buffer.RegularFrame
    | Some(_), replay_buffer.PromotedFrame
    -> #(upserts, current_access(state, viewer, target, is_message(fact.event)))
    Some(_), kind ->
      case fact.event, set.contains(upserts, fact.channel), kind {
        "THREAD_DELETE", _, _ -> #(upserts, True)
        // Thread-era frames replay only ahead of the upsert that converts them.
        _, True, _ -> #(
          upserts,
          current_access(state, viewer, target, True)
            && references_safe(state, viewer, fact),
        )
        // Unclassified frames after the cutover are regular channel traffic.
        _, False, replay_buffer.UnknownFrame -> #(
          upserts,
          current_access(state, viewer, target, is_message(fact.event)),
        )
        _, False, _ -> #(upserts, False)
      }
    None, _ -> #(upserts, True)
  }
}

fn is_message(event: String) -> Bool {
  string.starts_with(event, "MESSAGE_")
}

fn references_safe(
  state: GuildState,
  viewer: Viewer,
  fact: replay_buffer.Fact,
) -> Bool {
  case fact.references {
    Error(Nil) -> False
    Ok(references) ->
      list.all(references, fn(reference) {
        reference_access(state, viewer, reference)
      })
  }
}

fn reference_access(
  state: GuildState,
  viewer: Viewer,
  reference: replay_buffer.Reference,
) -> Bool {
  case id.channel_id(reference.channel) {
    Error(_) -> False
    Ok(channel) -> {
      let threads = guild_state.threads(state)
      case
        data.has_channel(guild_state.guild_data(state), channel),
        store.thread(threads, channel)
      {
        True, _ -> current_access(state, viewer, channel, reference.history)
        False, Some(row) ->
          thread_access(state, viewer, channel, row, reference.history)
        // Deleted, archived, or foreign: there is no current view to leak.
        False, None -> True
      }
    }
  }
}

fn thread_access(
  state: GuildState,
  viewer: Viewer,
  channel: ChannelId,
  row: thread.Thread,
  history: Bool,
) -> Bool {
  case viewer {
    Visiting(visitor:, grants:) ->
      visitor_snapshot.channel_visible(
        state,
        visitor,
        id.channel_id_to_int(channel),
      )
      && {
        !history
        || case thread.parent(row) {
          Some(parent) -> visitor_history(grants, parent)
          None -> False
        }
      }
    Member(ref) -> {
      let bits =
        access.thread_permissions(
          guild_state.threads(state),
          guild_state.thread_context(state),
          ref.user,
          row,
        )
      permissions.has(bits, permissions.ViewChannel)
      && { !history || permissions.has(bits, permissions.ReadMessageHistory) }
    }
  }
}

fn current_access(
  state: GuildState,
  viewer: Viewer,
  target: ChannelId,
  history: Bool,
) -> Bool {
  case viewer {
    Visiting(visitor:, grants:) ->
      visitor_snapshot.in_view(visitor, id.channel_id_to_int(target))
      && { !history || visitor_history(grants, target) }
    Member(ref) -> {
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
