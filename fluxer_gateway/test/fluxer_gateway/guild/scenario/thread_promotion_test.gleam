// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/cluster/relay
import fluxer_gateway/core/guild.{AsMember, Background, Focused, JoinRequest}
import fluxer_gateway/core/id
import fluxer_gateway/core/raw_json
import fluxer_gateway/core/session
import fluxer_gateway/guild/rpc
import fluxer_gateway/guild/rpc/params
import gleam/dynamic.{type Dynamic}
import gleam/dynamic/decode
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
