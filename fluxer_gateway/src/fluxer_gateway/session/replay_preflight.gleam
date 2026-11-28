// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/cluster/router
import fluxer_gateway/core/clock
import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/core/node
import fluxer_gateway/core/session.{type SessionRef}
import fluxer_gateway/guild/inbox
import fluxer_gateway/guild/manager/registry
import fluxer_gateway/guild/remote
import fluxer_gateway/session/links
import fluxer_gateway/session/replay_buffer.{type Entry}
import fluxer_gateway/session/state.{type State}
import fluxer_gateway/session/visits
import gleam/dict
import gleam/dynamic/decode
import gleam/erlang/process
import gleam/list
import gleam/option.{None, Some}
import gleam/result

const timeout_ms = 1000

pub fn safe(state: State, seq: Int) -> Bool {
  let groups =
    replay_buffer.after(state.replay, seq)
    |> list.fold(dict.new(), fn(groups, frame) {
      case replay_buffer.scope(frame) {
        Some(scope) ->
          case id.guild_id(scope.guild) {
            Ok(guild) ->
              case
                links.has(state.links, guild)
                || visits.is_visiting(state.visits, scope.guild)
              {
                True ->
                  dict.upsert(groups, guild, fn(previous) {
                    [frame, ..option.unwrap(previous, [])]
                  })
                False -> groups
              }
            Error(_) -> groups
          }
        None -> groups
      }
    })
  let reply = process.new_subject()
  let deadline = clock.deadline_in(timeout_ms)
  dict.each(groups, fn(guild, frames) {
    process.spawn_unlinked(fn() {
      process.send(
        reply,
        check(
          guild,
          state.me,
          list.reverse(frames),
          clock.remaining_ms(deadline),
        ),
      )
    })
  })
  collect(reply, dict.size(groups), deadline)
}

fn collect(
  reply: process.Subject(Bool),
  remaining: Int,
  deadline: clock.Deadline,
) -> Bool {
  case remaining {
    0 -> True
    _ ->
      case process.receive(reply, clock.remaining_ms(deadline)) {
        Ok(True) -> collect(reply, remaining - 1, deadline)
        _ -> False
      }
  }
}

fn check(
  guild: GuildId,
  ref: SessionRef,
  frames: List(Entry),
  timeout: Int,
) -> Bool {
  case router.owner(router.GuildKey(guild), node.Guilds) {
    router.Local -> check_local(guild, ref, frames, timeout)
    router.OwnerUnavailable(_) -> False
    router.Remote(owner) ->
      remote.call(
        owner,
        "fluxer_gateway@session@replay_preflight",
        "check_local",
        [
          remote.arg(guild),
          remote.arg(ref),
          remote.arg(frames),
          remote.arg(timeout),
        ],
        timeout,
        expecting: decode.bool,
      )
      |> result.unwrap(False)
  }
}

pub fn check_local(
  guild: GuildId,
  ref: SessionRef,
  frames: List(Entry),
  timeout: Int,
) -> Bool {
  case registry.lookup(guild) {
    Error(Nil) -> False
    Ok(handle) -> {
      let reply = process.new_subject()
      process.send(
        handle.control,
        inbox.CheckPromotionReplay(
          ref,
          frames,
          clock.monotonic_ms() + timeout,
          reply,
        ),
      )
      process.receive(reply, timeout) |> result.unwrap(False)
    }
  }
}
