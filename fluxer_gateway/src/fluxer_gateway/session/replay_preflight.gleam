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
import fluxer_gateway/session/replay_buffer.{
  type Entry, type Fact, type Scope, PromotedFrame, PromotionFrame,
}
import fluxer_gateway/session/state.{type State}
import fluxer_gateway/session/visits
import gleam/dict.{type Dict}
import gleam/dynamic/decode
import gleam/erlang/process
import gleam/list
import gleam/option
import gleam/result
import gleam/set

const timeout_ms = 1000

/// Ask the owning guild to vet the replay window, but only where a promotion
/// is involved. Guilds without promotion frames are never contacted, and the
/// guild receives compact facts rather than the buffered payloads.
pub fn safe(state: State, seq: Int) -> Bool {
  let checks =
    replay_buffer.after(state.replay, seq)
    |> group(fn(guild) {
      links.has(state.links, guild)
      || visits.is_visiting(state.visits, id.guild_id_to_int(guild))
    })
    |> dict.to_list
    |> list.filter_map(fn(pair) {
      case relevant(pair.1) {
        [] -> Error(Nil)
        facts -> Ok(#(pair.0, facts))
      }
    })
  let reply = process.new_subject()
  let deadline = clock.deadline_in(timeout_ms)
  list.each(checks, fn(check_pair) {
    let #(guild, facts) = check_pair
    process.spawn_unlinked(fn() {
      process.send(
        reply,
        check(guild, state.me, facts, clock.remaining_ms(deadline)),
      )
    })
  })
  collect(reply, list.length(checks), deadline)
}

fn group(
  frames: List(Entry),
  tracked: fn(GuildId) -> Bool,
) -> Dict(GuildId, List(#(Entry, Scope))) {
  list.fold(list.reverse(frames), dict.new(), fn(groups, frame) {
    case tracked_scope(frame, tracked) {
      Ok(#(guild, scope)) ->
        dict.upsert(groups, guild, fn(previous) {
          [#(frame, scope), ..option.unwrap(previous, [])]
        })
      Error(Nil) -> groups
    }
  })
}

fn tracked_scope(
  frame: Entry,
  tracked: fn(GuildId) -> Bool,
) -> Result(#(GuildId, Scope), Nil) {
  use scope <- result.try(option.to_result(replay_buffer.scope(frame), Nil))
  use guild <- result.try(id.guild_id(scope.guild) |> result.replace_error(Nil))
  case tracked(guild) {
    True -> Ok(#(guild, scope))
    False -> Error(Nil)
  }
}

/// The frames of one guild that a promotion could make unsafe to replay:
/// promotion frames, frames the guild marked as promoted-channel traffic, and
/// any frame for a channel whose promotion is itself in the window. Ordinary
/// thread and channel traffic yields nothing, so it needs no guild round trip.
pub fn relevant(frames: List(#(Entry, Scope))) -> List(Fact) {
  let promoted =
    list.filter_map(frames, fn(pair) {
      case { pair.1 }.kind {
        PromotionFrame -> Ok({ pair.1 }.channel)
        _ -> Error(Nil)
      }
    })
    |> set.from_list
  list.filter_map(frames, fn(pair) {
    let #(entry, scope) = pair
    case
      scope.kind == PromotionFrame
      || scope.kind == PromotedFrame
      || set.contains(promoted, scope.channel)
    {
      True -> Ok(replay_buffer.fact(entry, scope))
      False -> Error(Nil)
    }
  })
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
  facts: List(Fact),
  timeout: Int,
) -> Bool {
  case router.owner(router.GuildKey(guild), node.Guilds) {
    router.Local -> check_local(guild, ref, facts, timeout)
    router.OwnerUnavailable(_) -> False
    router.Remote(owner) ->
      remote.call(
        owner,
        "fluxer_gateway@session@replay_preflight",
        "check_local",
        [
          remote.arg(guild),
          remote.arg(ref),
          remote.arg(facts),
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
  facts: List(Fact),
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
          facts,
          clock.monotonic_ms() + timeout,
          reply,
        ),
      )
      process.receive(reply, timeout) |> result.unwrap(False)
    }
  }
}
