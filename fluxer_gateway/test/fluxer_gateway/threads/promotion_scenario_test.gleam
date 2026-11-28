// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/core/id
import fluxer_gateway/core/json_tree
import fluxer_gateway/core/session
import fluxer_gateway/threads/load
import fluxer_gateway/threads/rows
import fluxer_gateway/threads/state
import fluxer_gateway/threads/store
import fluxer_gateway/threads/thread
import fluxer_gateway/threads/value.{type Object}
import fluxer_gateway/threads/viewers
import gleam/dict
import gleam/erlang/process
import gleam/option.{None, Some}
import gleam/set

fn thread_object(key: Int, parent: Int) -> Object {
  [
    #("id", value.id_string(key)),
    #("parent_id", value.id_string(parent)),
    #("type", json_tree.Int(11)),
    #("name", json_tree.String("topic")),
  ]
}

fn row(key: Int, parent: Int) -> thread.Thread {
  let assert Ok(row) = thread.from_event(thread_object(key, parent))
  row
}

fn member(key: Int, user: Int) -> thread.ThreadMember {
  let assert Ok(member) =
    thread.member_from_object([
      #("id", value.id_string(key)),
      #("user_id", value.id_string(user)),
      #("flags", json_tree.Int(0)),
    ])
  member
}

pub fn retirement_survives_stale_load_and_handoff_with_other_threads_intact_test() {
  let assert Ok(user) = id.user_id(7)
  let ref =
    session.SessionRef(session.new_session_id(), user, process.new_subject())
  let viewer = state.Viewer(ref, False, True, [100, 101])
  let fresh =
    load.Payload(
      [row(100, 10), row(101, 10)],
      [member(100, 7), member(101, 7)],
      [],
    )
  let subs = state.no_subs()
  let start =
    store.new()
    |> store.set_load(state.Ready)
    |> store.install_payload(fresh)
    |> store.set_viewers(dict.from_list([#("viewer", viewer)]))
    |> store.set_subs(
      state.Subs(
        ..subs,
        list_sessions: dict.from_list([#(100, ["viewer"]), #(101, ["viewer"])]),
        presence_users: dict.from_list([#(7, [100, 101])]),
        list_dirty: set.from_list([100, 101]),
      ),
    )
  let retired = store.retire(start, 100, 400)
  let rows = store.rows(retired)
  let subs = store.subs(retired)
  assert rows.get_thread(rows, 100) == None
  assert rows.parent_thread_ids(rows, 10) == [101]
  assert rows.user_thread_ids(rows, 7) == [101]
  assert dict.get(subs.presence_users, 7) == Ok([101])
  assert dict.get(subs.list_sessions, 100) == Error(Nil)
  assert set.to_list(subs.list_dirty) == [101]
  let assert Ok(viewer) = dict.get(store.viewers(retired), "viewer")
  assert viewer.member_lists == [101]

  let #(restored, _, _) = store.restore_handoff(store.export_handoff(retired))
  let restored =
    restored
    |> store.install_payload(fresh)
    |> store.apply("THREAD_UPDATE", thread_object(100, 10), store.Replayed)
    |> store.apply(
      "THREAD_MEMBERS_UPDATE",
      [
        #("id", value.id_string(100)),
        #("_fluxer_thread", json_tree.Object(thread_object(100, 10))),
      ],
      store.Replayed,
    )
    |> store.apply("THREAD_CREATE", thread_object(102, 100), store.Live)
  assert store.promotion_id(restored, 100) == Some(400)
  assert rows.thread_ids(store.rows(restored)) == [101, 102]
  assert rows.parent_thread_ids(store.rows(restored), 100) == [102]
  assert viewers.thread_or_context(restored, 100, [
      #("_fluxer_thread", json_tree.Object(thread_object(100, 10))),
    ])
    == None
}
