// SPDX-License-Identifier: AGPL-3.0-or-later

// End-to-end RESUME / Reattach through a real session process. The fake guild
// registers a control inbox that never answers, so any frame that reaches the
// promotion preflight fails the resume: ordinary thread traffic must not.

import fluxer_gateway/core/dispatch_facts.{type ThreadMarker}
import fluxer_gateway/core/raw_json.{type RawJson}
import fluxer_gateway/core/session.{SessionGone}
import fluxer_gateway/session/control
import fluxer_gateway/session/links
import fluxer_gateway/session/replay_buffer
import gleam/int
import gleam/json
import gleam/list
import gleam/option.{Some}
import support/session_fake_guild as fake_guild
import support/session_harness.{Frame, Reattached} as h

const thread = 100

fn text(value: Int) -> String {
  int.to_string(value)
}

fn identify(token: String, debounce: Bool) -> session.Identify {
  session.Identify(
    ..h.identify(token),
    flags: session.IdentifyFlags(
      debounce_message_reactions: debounce,
      channel_threads: True,
      thread_promotion: True,
      guild_visits: False,
      stage_channels: False,
      favorites: False,
      stage_voice_states: False,
    ),
  )
}

fn linked(
  token: String,
  guild: Int,
  debounce: Bool,
) -> #(session.SessionRef, h.FakeSocket, Int) {
  let socket = h.fake_socket()
  let assert Ok(ref) = h.start_session(identify(token, debounce), socket)
  let assert Ok(_) = h.await_event(socket, "READY", 8000)
  assert h.wait_until(
    fn() { links.has(h.state_of(ref).links, h.guild_id(guild)) },
    5000,
  )
  let _ = h.collect(socket, 100)
  #(ref, socket, h.state_of(ref).seq)
}

fn send(
  ref: session.SessionRef,
  guild: Int,
  event: String,
  payload: RawJson,
  marker: ThreadMarker,
) -> Nil {
  let facts =
    dispatch_facts.DispatchFacts(
      ..dispatch_facts.scan(event, payload),
      thread: marker,
    )
  session.send(
    ref,
    session.GuildDispatch(h.guild_id(guild), event, payload, facts),
  )
}

fn reply(guild: Int, id: Int, channel: Int) -> RawJson {
  raw_json.from_json(
    json.object([
      #("id", json.string(text(id))),
      #("guild_id", json.string(text(guild))),
      #("channel_id", json.string(text(channel))),
      #("type", json.int(19)),
      #(
        "message_reference",
        json.object([
          #("message_id", json.string("5")),
          #("channel_id", json.string(text(channel))),
          #("guild_id", json.string(text(guild))),
        ]),
      ),
    ]),
  )
}

fn archived(guild: Int) -> RawJson {
  raw_json.from_json(
    json.object([
      #("id", json.string(text(thread))),
      #("guild_id", json.string(text(guild))),
      #("parent_id", json.string("10")),
      #("type", json.int(11)),
      #("thread_metadata", json.object([#("archived", json.bool(True))])),
    ]),
  )
}

fn thread_traffic(ref: session.SessionRef, guild: Int) -> Nil {
  // C1: replies inside an active thread reference the thread itself.
  send(
    ref,
    guild,
    "MESSAGE_CREATE",
    reply(guild, 900, thread),
    dispatch_facts.Scoped,
  )
  send(
    ref,
    guild,
    "MESSAGE_UPDATE",
    reply(guild, 900, thread),
    dispatch_facts.Scoped,
  )
  // C2: the thread is then archived (and gone from any thread store).
  send(ref, guild, "THREAD_UPDATE", archived(guild), dispatch_facts.Scoped)
  send(
    ref,
    guild,
    "MESSAGE_CREATE",
    reply(guild, 901, 20),
    dispatch_facts.Regular,
  )
}

fn replayed(frames: List(h.Frame)) -> List(String) {
  list.filter_map(frames, fn(frame) {
    case frame {
      Frame(_, event, _) -> Ok(event)
      Reattached -> Ok("REATTACHED")
      _ -> Error(Nil)
    }
  })
}

pub fn resume_replays_active_and_archived_thread_traffic_test() {
  let guild = h.unique_user()
  let fake = fake_guild.start(guild, fake_guild.Accept)
  use <- h.with_api(
    h.session_api(h.session_data(h.unique_user(), False, [guild])),
  )
  let #(ref, socket, seq) = linked("tok-promo-resume", guild, False)
  thread_traffic(ref, guild)
  h.drop_socket(socket)
  assert h.wait_until(fn() { h.is_detached(ref) }, 2000)
  let fresh = h.fake_socket()
  assert h.resume(ref, "tok-promo-resume", seq, fresh) == Ok(ref)
  assert replayed(h.collect(fresh, 300))
    == [
      "MESSAGE_CREATE", "MESSAGE_UPDATE", "THREAD_UPDATE", "MESSAGE_CREATE",
      "RESUMED",
    ]
  h.terminate(ref)
  fake_guild.crash(fake)
}

pub fn reattach_replays_active_and_archived_thread_traffic_test() {
  let guild = h.unique_user()
  let fake = fake_guild.start(guild, fake_guild.Accept)
  use <- h.with_api(
    h.session_api(h.session_data(h.unique_user(), False, [guild])),
  )
  let #(ref, socket, seq) = linked("tok-promo-reattach", guild, False)
  thread_traffic(ref, guild)
  h.drop_socket(socket)
  assert h.wait_until(fn() { h.is_detached(ref) }, 2000)
  let fresh = h.fake_socket()
  control.send(ref, control.Reattach(fresh.ref, seq))
  assert replayed(h.collect(fresh, 300))
    == [
      "MESSAGE_CREATE", "MESSAGE_UPDATE", "THREAD_UPDATE", "MESSAGE_CREATE",
      "REATTACHED",
    ]
  assert !h.is_detached(ref)
  h.terminate(ref)
  fake_guild.crash(fake)
}

// C3: promoted-channel traffic is still vetted by the guild owner; here the
// owner never answers, so the resume fails closed instead of replaying.
pub fn promoted_channel_traffic_is_still_checked_with_the_owner_test() {
  let guild = h.unique_user()
  let fake = fake_guild.start(guild, fake_guild.Accept)
  use <- h.with_api(
    h.session_api(h.session_data(h.unique_user(), False, [guild])),
  )
  let #(ref, socket, seq) = linked("tok-promo-checked", guild, False)
  send(
    ref,
    guild,
    "MESSAGE_CREATE",
    reply(guild, 902, thread),
    dispatch_facts.Promoted,
  )
  h.drop_socket(socket)
  assert h.wait_until(fn() { h.is_detached(ref) }, 2000)
  assert h.resume(ref, "tok-promo-checked", seq, h.fake_socket())
    == Error(SessionGone)
  h.terminate(ref)
  fake_guild.crash(fake)
}

// H6: a debounced reaction in a promoted channel is buffered with its
// promoted-channel scope, not as an unscoped frame.
pub fn debounced_reactions_in_a_promoted_channel_keep_their_scope_test() {
  let guild = h.unique_user()
  let fake = fake_guild.start(guild, fake_guild.Accept)
  use <- h.with_api(
    h.session_api(h.session_data(h.unique_user(), False, [guild])),
  )
  let #(ref, _socket, _) = linked("tok-promo-reaction", guild, True)
  let payload =
    raw_json.from_json(
      json.object([
        #("guild_id", json.string(text(guild))),
        #("channel_id", json.string(text(thread))),
        #("message_id", json.string("900")),
        #("user_id", json.string("2")),
        #("emoji", json.object([#("name", json.string("x"))])),
      ]),
    )
  send(ref, guild, "MESSAGE_REACTION_ADD", payload, dispatch_facts.Promoted)
  let scoped = fn() {
    replay_buffer.to_list(h.state_of(ref).replay)
    |> list.filter_map(fn(entry) {
      case entry.event, replay_buffer.scope(entry) {
        "MESSAGE_REACTION_ADD", Some(scope) -> Ok(scope.kind)
        _, _ -> Error(Nil)
      }
    })
  }
  assert h.wait_until(fn() { scoped() != [] }, 3000)
  assert scoped() == [replay_buffer.PromotedFrame]
  h.terminate(ref)
  fake_guild.crash(fake)
}
