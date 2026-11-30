// SPDX-License-Identifier: AGPL-3.0-or-later

import fluxer_gateway/core/id.{type GuildId}
import fluxer_gateway/guild/data.{type GuildData}
import fluxer_gateway/guild/inbox.{type Handle}
import fluxer_gateway/guild/members.{type MembersTable}
import fluxer_gateway/guild/names
import fluxer_gateway/guild/table.{type Table}
import fluxer_gateway/member_list
import fluxer_gateway/perms
import gleam/erlang/process
import gleam/result

pub type View {
  View(
    handle: Handle,
    data: GuildData,
    members: MembersTable,
    reader: perms.Reader,
    counts: member_list.CountsHandle,
    public_online: Int,
    version: Int,
    /// The ACL revision of `reader` when this view was published. Unlike
    /// `version`, which moves on every message (`last_message_id`), it only
    /// changes when channels, roles, members, overwrites or promotions do, so
    /// liveness checks do not spuriously fail in busy guilds. A rebuilt engine
    /// restarts its revision, so `is_live` compares the reader as well.
    revision: Int,
  )
}

fn rows() -> Table(Int, View) {
  table.named(names.read_model_table)
}

pub fn put(guild: GuildId, view: View) -> Nil {
  table.insert(rows(), id.guild_id_to_int(guild), view)
}

pub fn get(guild: GuildId) -> Result(View, Nil) {
  use view <- result.try(table.lookup(rows(), id.guild_id_to_int(guild)))
  // The row was just read, so only its owner can make it unusable; a newer
  // revision published meanwhile is for the caller's retry to notice.
  case is_owned(view) {
    True -> Ok(view)
    False -> Error(Nil)
  }
}

/// The view is the one currently published for its guild: same owner, same
/// perms engine and ACL revision.
pub fn is_live(view: View) -> Bool {
  current(view, fn(found) {
    found.reader == view.reader && found.revision == view.revision
  })
}

/// The view's guild process still owns the published row, even if a newer
/// ACL revision has been published since. Readers that exhaust their retries
/// against a churning ACL answer from such a view, which is no staler than
/// the read model always was; a stopped or restarted guild never qualifies.
pub fn is_owned(view: View) -> Bool {
  current(view, fn(_) { True })
}

fn current(view: View, same: fn(View) -> Bool) -> Bool {
  process.is_alive(view.handle.pid)
  && members.is_alive(view.members)
  && case table.lookup(rows(), id.guild_id_to_int(view.handle.ref.guild)) {
    Ok(found) -> found.handle.pid == view.handle.pid && same(found)
    Error(Nil) -> False
  }
}

pub fn delete(guild: GuildId, owner: process.Pid) -> Nil {
  case table.lookup(rows(), id.guild_id_to_int(guild)) {
    Ok(view) if view.handle.pid == owner ->
      table.delete_row(rows(), id.guild_id_to_int(guild), view)
    _ -> Nil
  }
}

pub fn online_count(view: View) -> Int {
  member_list.counts(view.counts).1
}
