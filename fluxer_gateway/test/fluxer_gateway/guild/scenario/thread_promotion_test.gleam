// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/cluster/relay
import fluxer_gateway/core/guild.{
  AsMember, AsVisitor, Background, Focused, JoinRequest,
}
import fluxer_gateway/core/id
import fluxer_gateway/core/raw_json
import fluxer_gateway/core/session
import fluxer_gateway/guild/rpc
import fluxer_gateway/guild/rpc/params
import fluxer_gateway/session/replay_buffer
import fluxer_gateway/session/replay_preflight
import gleam/dynamic.{type Dynamic}
import gleam/dynamic/decode
import gleam/int
import gleam/json.{type Json}
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import support/guild_api
import support/guild_fixture.{MemberAllow, MemberDeny, RoleDeny} as fixture
import support/guild_session as fake

const target = 100

const source = 10

const category = 20

const promotion = 400

const history = 65_536

fn guild() -> fixture.Guild {
  fixture.new(1)
  |> fixture.with_channel(source, 0, None, [MemberDeny(4, history)])
  |> fixture.with_channel(category, 4, None, [])
  |> fixture.with_member(2, [])
  |> fixture.with_member(3, [])
  |> fixture.with_member(4, [])
  |> fixture.with_member(5, [])
}

fn command(guild: Int, promotion_id: Int, overwrites: Json) -> Json {
  json.object([
    #("guild_id", id.json(guild)),
    #("channel_id", id.json(target)),
    #("promotion_id", id.json(promotion_id)),
    #(
      "source",
      json.object([
        #("parent_id", id.json(source)),
        #("parent_message_id", id.json(target)),
        #("thread_type", json.int(12)),
        #("parent_name", json.string("source")),
        #("thread_name", json.string("discussion")),
        #("promoter_id", id.json(2)),
        #("member_ids", json.array([2, 3], id.json)),
      ]),
    ),
    #(
      "channel",
      json.object([
        #("id", id.json(target)),
        #("guild_id", id.json(guild)),
        #("type", json.int(0)),
        #("parent_id", id.json(category)),
        #("position", json.int(8)),
        #("name", json.string("continued")),
        #("last_message_id", id.json(123)),
        #("permission_overwrites", overwrites),
        #(
          "thread_promotion",
          json.object([
            #("promotion_id", id.json(promotion_id)),
            #("starter_message_id", id.json(target)),
            #("promoted_at", json.string("2026-11-28T08:00:00.000Z")),
          ]),
        ),
      ]),
    ),
    #(
      "source_parent_update",
      json.object([
        #("id", id.json(source)),
        #("guild_id", id.json(guild)),
        #("last_message_id", id.json(99)),
      ]),
    ),
  ])
}

fn promote(guild: Int, promotion_id: Int) {
  command(
    guild,
    promotion_id,
    json.array(
      [
        RoleDeny(guild, fixture.view_channel),
        MemberAllow(2, fixture.view_channel + history),
        MemberAllow(4, fixture.view_channel),
      ],
      fixture.overwrite_json,
    ),
  )
  |> invoke("guild.promote_thread", _)
}

fn invoke(method: String, payload: Json) {
  let assert Ok(params) = params.of_object(raw_json.from_json(payload))
  rpc.handle_local(method, params)
}

fn join(handle, user: Int, threads: Bool, upgraded: Bool) -> fake.FakeSession {
  let found = fake.start(user)
  let request = fake.request(found, Focused, AsMember)
  let flags = request.flags
  let request =
    JoinRequest(
      ..request,
      flags: session.IdentifyFlags(
        ..flags,
        channel_threads: threads,
        thread_promotion: upgraded,
      ),
    )
  assert fake.is_joined(fake.join_with(found, handle, request))
  found
}

fn transitions(found: fake.FakeSession) -> List(Option(#(String, Dynamic))) {
  fake.drain(found, 25)
  |> list.filter_map(fn(seen) {
    case seen {
      fake.Inbox(session.PromotionTransition(_, _, _, Some(#(event, wire)))) ->
        Ok(Some(#(event, fake.parse(wire))))
      fake.Inbox(session.PromotionTransition(_, _, _, None)) -> Ok(None)
      _ -> Error(Nil)
    }
  })
}

fn thread(guild: Int, thread_id: Int, parent: Int, kind: Int) -> Json {
  json.object([
    #("id", id.json(thread_id)),
    #("guild_id", id.json(guild)),
    #("type", json.int(kind)),
    #("parent_id", id.json(parent)),
    #("name", json.string("discussion")),
    #("thread_metadata", json.object([#("archived", json.bool(False))])),
  ])
}

pub fn audience_matrix_and_acknowledged_idempotence_test() {
  use api <- guild_api.with_api
  let guild = guild()
  let handle = fixture.started(api, guild)
  let retained = join(handle, 2, True, True)
  let lost = join(handle, 3, True, True)
  let incapable = join(handle, 2, False, False)
  let reconnect = join(handle, 2, True, False)
  let gained = join(handle, 4, True, False)
  let upgraded_gained = join(handle, 4, True, True)
  let older_lost = join(handle, 3, True, False)
  let denied = join(handle, 5, True, True)

  let assert Ok(receipt) = promote(guild.id, promotion)
  assert json.to_string(receipt)
    == "{\"applied\":true,\"promotion_id\":\"400\"}"
  let assert [Some(#("THREAD_PROMOTED", upsert))] = transitions(retained)
  assert fake.text_at(upsert, ["action"]) == Some("upsert")
  assert fake.text_at(upsert, ["channel_id"]) == Some("100")
  assert fake.text_at(upsert, ["channel", "id"]) == Some("100")
  assert fake.text_at(upsert, ["channel", "thread_promotion", "promotion_id"])
    == Some("400")
  assert fake.text_at(upsert, ["source", "parent_id"]) == Some("10")
  assert fake.text_at(upsert, ["source", "parent_message_id"]) == Some("100")
  assert decode.run(upsert, decode.at(["source", "member_ids"], decode.dynamic))
    |> result.is_error

  let assert [Some(#("THREAD_PROMOTED", removal))] = transitions(lost)
  assert fake.text_at(removal, ["action"]) == Some("remove_thread_view")
  assert fake.text_at(removal, ["promotion_id"]) == Some("400")
  assert decode.run(removal, decode.at(["channel"], decode.dynamic))
    |> result.is_error

  let assert [Some(#("CHANNEL_CREATE", created))] = transitions(incapable)
  assert fake.text_at(created, ["id"]) == Some("100")
  assert transitions(reconnect) == [None]
  let assert [Some(#("CHANNEL_CREATE", created))] = transitions(gained)
  assert fake.text_at(created, ["id"]) == Some("100")

  let assert [Some(#("THREAD_PROMOTED", gained))] = transitions(upgraded_gained)
  assert fake.text_at(gained, ["action"]) == Some("upsert")
  assert decode.run(
      gained,
      decode.at(["source", "parent_message_id"], decode.optional(decode.string)),
    )
    == Ok(None)
  let assert [Some(#("THREAD_DELETE", deleted))] = transitions(older_lost)
  assert fake.text_at(deleted, ["id"]) == Some("100")
  assert fake.text_at(deleted, ["parent_id"]) == Some("10")
  assert transitions(denied) == []

  let assert Ok(receipt) = promote(guild.id, promotion)
  assert json.to_string(receipt)
    == "{\"already_applied\":true,\"promotion_id\":\"400\"}"
  assert transitions(retained) == []
  assert promote(guild.id, promotion + 1) |> result.is_error

  fixture.dispatch(
    handle,
    "CHANNEL_DELETE",
    fixture.channel(guild.id, target, 0, None, []),
  )
  fixture.sync(handle)
  let assert Ok(receipt) = promote(guild.id, promotion)
  assert json.to_string(receipt)
    == "{\"already_applied\":true,\"promotion_id\":\"400\"}"
  let fresh = fake.start(2)
  assert !list.contains(
    fake.channel_ids(fake.join_with(
      fresh,
      handle,
      fake.request(fresh, Background, AsMember),
    )),
    "100",
  )
  fixture.stop(guild)
}

pub fn stale_loader_and_events_cannot_restore_a_promoted_thread_test() {
  use api <- guild_api.with_api
  let guild = guild()
  guild_api.override(
    api,
    "guild_thread_flip_data",
    None,
    guild_api.Delayed(
      250,
      guild_api.Data(
        json.object([
          #(
            "threads",
            json.preprocessed_array([thread(guild.id, target, source, 12)]),
          ),
          #(
            "thread_members",
            json.preprocessed_array([
              json.object([#("id", id.json(target)), #("user_id", id.json(2))]),
            ]),
          ),
        ]),
      ),
    ),
  )
  let handle = fixture.started(api, guild)
  let retained = join(handle, 2, True, True)
  let assert Ok(_) = promote(guild.id, promotion)
  let assert [Some(#("THREAD_PROMOTED", _))] = transitions(retained)
  fixture.dispatch(
    handle,
    "THREAD_CREATE",
    thread(guild.id, target, source, 12),
  )
  fixture.dispatch(
    handle,
    "THREAD_UPDATE",
    thread(guild.id, target, source, 12),
  )
  fixture.dispatch(
    handle,
    "THREAD_MEMBER_UPDATE",
    json.object([
      #("id", id.json(target)),
      #("user_id", id.json(5)),
      #("_fluxer_thread", thread(guild.id, target, source, 12)),
    ]),
  )
  fixture.dispatch(
    handle,
    "THREAD_MEMBERS_UPDATE",
    json.object([
      #("id", id.json(target)),
      #("member_count", json.int(1)),
      #("_fluxer_thread", thread(guild.id, target, source, 12)),
    ]),
  )
  fixture.dispatch(
    handle,
    "MESSAGE_CREATE",
    json.object([
      #("id", id.json(901)),
      #("channel_id", id.json(target)),
      #("_fluxer_thread", thread(guild.id, target, source, 12)),
    ]),
  )
  fixture.dispatch(
    handle,
    "MESSAGE_CREATE",
    json.object([
      #("id", id.json(900)),
      #("channel_id", id.json(target)),
      #("author", json.object([#("id", id.json(2))])),
    ]),
  )
  fixture.dispatch(handle, "THREAD_CREATE", thread(guild.id, 101, target, 11))
  // A non-bot GUILD_CREATE lists joined threads only, so join the new child.
  fixture.dispatch(
    handle,
    "THREAD_MEMBERS_UPDATE",
    json.object([
      #("id", id.json(101)),
      #("guild_id", id.json(guild.id)),
      #("member_count", json.int(1)),
      #(
        "added_members",
        json.preprocessed_array([
          json.object([
            #("id", id.json(101)),
            #("user_id", id.json(2)),
            #("join_timestamp", json.string("2026-11-28T08:00:00.000Z")),
            #("flags", json.int(0)),
          ]),
        ]),
      ),
    ]),
  )
  fixture.sync(handle)
  relay.settle(1000)
  let messages =
    fake.dispatches(retained, 35)
    |> list.filter_map(fn(pair) {
      case pair.0 {
        "MESSAGE_CREATE" ->
          fake.text_at(pair.1, ["id"]) |> option.to_result(Nil)
        _ -> Error(Nil)
      }
    })
  assert messages == ["900"]
  let fresh = fake.start(2)
  let assert Some(created) =
    fake.guild_create(fake.join_with(
      fresh,
      handle,
      fake.request(fresh, Background, AsMember),
    ))
  assert {
      fake.ids_at(created, ["channels"], "id")
      |> list.filter(fn(id) { id == "100" })
    }
    == ["100"]
  assert fake.ids_at(created, ["threads"], "id") == ["101"]
  assert_new_channel_activity(created)
  fake.op(
    fresh,
    handle,
    session.LazyRequest(
      fixture.to_dynamic(
        json.object([
          #("active", json.bool(True)),
        ]),
      ),
    ),
  )
  let assert Some(synced) = fake.await_event(fresh, "GUILD_SYNC", 1000)
  assert list.contains(fake.ids_at(synced, ["channels"], "id"), "100")
  assert !list.contains(fake.ids_at(synced, ["threads"], "id"), "100")
  fixture.stop(guild)
}

fn assert_new_channel_activity(created: Dynamic) {
  let assert Ok(channels) =
    decode.run(created, decode.at(["channels"], decode.list(decode.dynamic)))
  let assert Ok(row) =
    list.find(channels, fn(row) { fake.text_at(row, ["id"]) == Some("100") })
  assert fake.text_at(row, ["last_message_id"]) == Some("900")
  let assert Ok(parent) =
    list.find(channels, fn(row) { fake.text_at(row, ["id"]) == Some("10") })
  assert fake.text_at(parent, ["last_message_id"]) == Some("99")
}

pub fn malformed_acl_and_generic_promotion_dispatches_are_rejected_test() {
  use api <- guild_api.with_api
  let guild = guild()
  let handle = fixture.started(api, guild)
  let invalid =
    json.preprocessed_array([
      json.object([
        #("id", id.json(5)),
        #("type", json.int(1)),
        #("allow", json.string("18446744073709551616")),
        #("deny", json.string("0")),
      ]),
    ])
  assert invoke("guild.promote_thread", command(guild.id, promotion, invalid))
    |> result.is_error
  list.each(["THREAD_PROMOTE", "thread_promoted"], fn(event) {
    let dispatch =
      json.object([
        #("guild_id", id.json(guild.id)),
        #("event", json.string(event)),
        #("data", command(guild.id, promotion, json.preprocessed_array([]))),
      ])
    assert invoke("guild.dispatch", dispatch) |> result.is_error
  })
  let found = fake.start(2)
  assert !list.contains(fake.channel_ids(fake.join(found, handle)), "100")
  fixture.stop(guild)
}

const thread_permission = 17_179_869_184

fn promoted_channel(guild: Int, promotion_id: Int, overwrites: Json) -> Json {
  json.object([
    #("id", id.json(target)),
    #("guild_id", id.json(guild)),
    #("type", json.int(0)),
    #("parent_id", id.json(category)),
    #("position", json.int(8)),
    #("name", json.string("continued")),
    #("last_message_id", id.json(123)),
    #("permission_overwrites", overwrites),
    #(
      "thread_promotion",
      json.object([
        #("promotion_id", id.json(promotion_id)),
        #("starter_message_id", id.json(target)),
        #("promoted_at", json.string("2026-11-28T08:00:00.000Z")),
      ]),
    ),
  ])
}

fn standard_overwrites(guild: Int) -> Json {
  json.array(
    [
      RoleDeny(guild, fixture.view_channel),
      MemberAllow(2, fixture.view_channel + history),
      MemberAllow(4, fixture.view_channel),
    ],
    fixture.overwrite_json,
  )
}

fn replay_ok(
  guild: Int,
  found: fake.FakeSession,
  facts: List(replay_buffer.Fact),
) -> Bool {
  let assert Ok(guild_id) = id.guild_id(guild)
  replay_preflight.check_local(guild_id, found.ref, facts, 2000)
}

fn fact(
  event: String,
  channel: Int,
  kind: replay_buffer.Kind,
) -> replay_buffer.Fact {
  replay_buffer.Fact(
    event:,
    channel:,
    kind:,
    promotion: None,
    action: None,
    references: Ok([]),
  )
}

fn upsert(promotion_id: Int) -> replay_buffer.Fact {
  replay_buffer.Fact(
    event: "THREAD_PROMOTED",
    channel: target,
    kind: replay_buffer.PromotionFrame,
    promotion: Some(promotion_id),
    action: Some("upsert"),
    references: Ok([replay_buffer.Reference(source, True)]),
  )
}

// C1 / C2: an ordinary thread (active, archived, deleted or unknown to a
// loading store) is never promotion state and always replays.
pub fn ordinary_thread_replay_is_never_rejected_test() {
  use api <- guild_api.with_api
  let guild = guild()
  let handle = fixture.started(api, guild)
  let member = join(handle, 2, True, True)
  fixture.dispatch(handle, "THREAD_CREATE", thread(guild.id, 101, source, 11))
  fixture.sync(handle)
  let reply_elsewhere =
    replay_buffer.Fact(
      ..fact("MESSAGE_CREATE", source, replay_buffer.RegularFrame),
      references: Ok([replay_buffer.Reference(101, True)]),
    )
  assert replay_ok(guild.id, member, [
    fact("MESSAGE_CREATE", 101, replay_buffer.ThreadFrame),
    fact("MESSAGE_UPDATE", 101, replay_buffer.ThreadFrame),
    reply_elsewhere,
    fact("MESSAGE_CREATE", 555, replay_buffer.ThreadFrame),
    fact("THREAD_UPDATE", 555, replay_buffer.ThreadFrame),
    fact("THREAD_MEMBERS_UPDATE", 555, replay_buffer.ThreadFrame),
    fact("MESSAGE_REACTION_ADD", 555, replay_buffer.UnknownFrame),
  ])
  fixture.stop(guild)
}

// C3 / H6: promotion windows are checked against current access, and
// post-cutover traffic in the promoted channel replays as regular traffic
// even when it was buffered without a thread marker (debounced reactions).
pub fn promoted_channel_replay_follows_current_access_test() {
  use api <- guild_api.with_api
  let guild = guild()
  let handle = fixture.started(api, guild)
  let retained = join(handle, 2, True, True)
  let lost = join(handle, 3, True, True)
  let assert Ok(_) = promote(guild.id, promotion)
  let window = [
    fact("MESSAGE_CREATE", target, replay_buffer.ThreadFrame),
    upsert(promotion),
  ]
  assert replay_ok(guild.id, retained, window)
  assert !replay_ok(guild.id, lost, window)
  assert !replay_ok(guild.id, retained, [
    fact("MESSAGE_CREATE", target, replay_buffer.ThreadFrame),
    upsert(promotion + 1),
  ])
  let after = [
    fact("MESSAGE_CREATE", target, replay_buffer.PromotedFrame),
    fact("MESSAGE_REACTION_ADD", target, replay_buffer.UnknownFrame),
    fact("MESSAGE_REACTION_ADD_MANY", target, replay_buffer.PromotedFrame),
  ]
  assert replay_ok(guild.id, retained, after)
  assert !replay_ok(guild.id, lost, after)
  assert !replay_ok(guild.id, retained, [
    fact("MESSAGE_CREATE", target, replay_buffer.ThreadFrame),
  ])
  fixture.stop(guild)
}

// H7: a visitor focused on a public thread replays its messages.
pub fn visitor_replays_messages_of_a_focused_public_thread_test() {
  use api <- guild_api.with_api
  let guild =
    guild()
    |> fixture.with_property(
      "features",
      json.array(["VISITS_ENABLED"], json.string),
    )
  let handle = fixture.started(api, guild)
  fixture.dispatch(handle, "THREAD_CREATE", thread(guild.id, 101, source, 11))
  fixture.sync(handle)
  let visitor = fake.start(9)
  assert fake.is_joined(fake.join_with(
    visitor,
    handle,
    fake.request(visitor, Background, AsVisitor(False, False, "verified", None)),
  ))
  assert replay_ok(guild.id, visitor, [
    fact("MESSAGE_CREATE", 101, replay_buffer.ThreadFrame),
    fact("MESSAGE_UPDATE", 101, replay_buffer.ThreadFrame),
    fact("MESSAGE_REACTION_ADD", 101, replay_buffer.UnknownFrame),
  ])
  fixture.stop(guild)
}

// H8: a reload that loads the committed channel before guild.promote_thread
// arrives must not turn the promotion into a silent `already_applied`.
pub fn reload_before_promote_still_delivers_the_transition_test() {
  use api <- guild_api.with_api
  let guild = guild()
  let handle = fixture.started(api, guild)
  let retained = join(handle, 2, True, True)
  let incapable = join(handle, 2, False, False)
  fixture.publish(
    api,
    fixture.Guild(
      ..guild,
      channels: list.append(guild.channels, [
        promoted_channel(guild.id, promotion, standard_overwrites(guild.id)),
      ]),
    ),
  )
  let assert Ok(_) =
    invoke("guild.reload", json.object([#("guild_id", id.json(guild.id))]))
  fixture.sync(handle)
  let assert Ok(receipt) = promote(guild.id, promotion)
  assert json.to_string(receipt)
    == "{\"applied\":true,\"promotion_id\":\"400\"}"
  let assert [Some(#("THREAD_PROMOTED", upsert))] = transitions(retained)
  assert fake.text_at(upsert, ["action"]) == Some("upsert")
  assert fake.text_at(upsert, ["channel", "id"]) == Some("100")
  let assert [Some(#("CHANNEL_CREATE", _))] = transitions(incapable)
  let assert Ok(receipt) = promote(guild.id, promotion)
  assert json.to_string(receipt)
    == "{\"already_applied\":true,\"promotion_id\":\"400\"}"
  assert transitions(retained) == []
  fixture.stop(guild)
}

fn overwrite_allow(channel: Dynamic, user: String) -> Option(String) {
  decode.run(
    channel,
    decode.at(["permission_overwrites"], decode.list(decode.dynamic)),
  )
  |> result.unwrap([])
  |> list.find(fn(row) { fake.text_at(row, ["id"]) == Some(user) })
  |> result.map(fn(row) { fake.text_at(row, ["allow"]) })
  |> result.unwrap(None)
}

// H9: legacy (non-thread) clients get the promoted channel with thread
// permission bits masked, like every other CHANNEL_CREATE they receive.
pub fn legacy_channel_create_masks_thread_permission_bits_test() {
  use api <- guild_api.with_api
  let guild = guild()
  let handle = fixture.started(api, guild)
  let retained = join(handle, 2, True, True)
  let incapable = join(handle, 2, False, False)
  let granted = fixture.view_channel + history + thread_permission
  let assert Ok(_) =
    command(
      guild.id,
      promotion,
      json.array(
        [
          RoleDeny(guild.id, fixture.view_channel),
          MemberAllow(2, granted),
        ],
        fixture.overwrite_json,
      ),
    )
    |> invoke("guild.promote_thread", _)
  let assert [Some(#("THREAD_PROMOTED", upsert))] = transitions(retained)
  let assert Ok(channel) =
    decode.run(upsert, decode.at(["channel"], decode.dynamic))
  assert overwrite_allow(channel, "2") == Some(int.to_string(granted))
  let assert [Some(#("CHANNEL_CREATE", created))] = transitions(incapable)
  assert overwrite_allow(created, "2")
    == Some(int.to_string(fixture.view_channel + history))
  fixture.stop(guild)
}
