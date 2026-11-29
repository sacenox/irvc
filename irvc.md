# IRVC — Design

A WebRTC-powered text and voice chat. Private, self-hosted, personal server.

## Goal

Small, private chat + voice for 4–6 people on one VPS. No data gathering, full ownership.

## Scope (MVP)

**In:**
- Server-side accounts, invite-only.
- Text channels and 1-on-1 DMs with persisted history (IRC-like), GFM markdown, multiline compose, mentions, message editing and deletion.
- Group chats, private to their members: any user starts one with two or more others, any member adds a user or leaves.
- Message history paged on demand, and pinned messages per channel in a sidebar.
- A mentions view listing `@username`, `@everyone` and `@here` callouts, with `@everyone` and `@here` mutable per channel.
- Text and voice channels created and deleted from the sidebar; the seeded channels are permanent.
- Image and video attachments, stored on disk.
- Voice channels, ephemeral (not recorded), with mute, deafen, per-peer volume, mic processing, a level-based noise gate, and a join/leave tone.
- Screen sharing into a voice channel, with tab/system audio, simulcast, and a 720p/1080p quality choice.
- 1-on-1 voice and video calls inside a DM, with a ring tone the callee can switch off.
- Presence: online/offline, plus who is in each voice channel without joining.
- Client themes, font size, per-user voice settings.
- One server per deployment, seeded with one text and one voice channel.

**Out (now):**
- Large scale, multi-node, clustering.
- Recording, and video outside DM calls.
- Group calls; only 1-on-1 calls exist. No calls in a group chat.
- Naming a group chat, removing another member, owners or admins of a chat.
- Message search.
- Desktop or push notifications, notification sounds, jumping from a mention to a message on a page that is not loaded.
- Reserving the usernames `everyone` and `here`.
- Email, OAuth, passkeys.
- Backups.
- Password reset via email (admin resets manually).

## Architecture

One VPS, three processes:

- **LiveKit** — self-hosted, voice and screen share. Own ports: signal `7880`, TCP `7881`, media `50000-60000/udp`. Media ports exposed raw, not proxied.
- **Gin server (Go)** — API, auth, invite/session handling, LiveKit token minting, text chat and presence over WebSocket, media upload/serve, SQLite.
- **Caddy** — TLS + reverse proxy for frontend and API. Terminates TLS; proxies `wss` to LiveKit signal.

Split:
- Text → our WebSocket + SQLite. LiveKit not involved.
- Voice → LiveKit. Ephemeral. The Go server mints tokens but never dials LiveKit.
- Presence → our WebSocket (connected = online; voice occupancy broadcast to all).
- Media → disk under the media dir, served by Go.

## Auth & Identity

- Invite links: single-use, 14-day expiry. Anyone with a link creates a user and joins.
- Revoke = delete the row.
- Passwords hashed with argon2id.
- Login → session cookie (`HttpOnly`, `Secure`, `SameSite=Lax`), 30-day TTL, server-side session row. Cookie value is HMAC-signed.
- Server mints a short-lived LiveKit token when a voice channel or DM call is joined.
- Rate limit login and invite-claim endpoints (per IP).
- No email. Admin resets passwords by hand.

## Data (SQLite)

WAL mode, `busy_timeout`. One file, the only state; uploaded media lives in the media dir.

```
users    (id, username, pass_hash, created_at)
invites  (token, created_by, expires_at, used_by, used_at)
sessions (id, user_id, expires_at)
channels (id, type, name, position, permanent, created_at)   -- type: text | voice | dm | group
members  (channel_id, user_id)
messages (id, channel_id, user_id, body, created_at, edited_at)
reactions (message_id, user_id, reaction)
mentions (message_id, user_id, kind)                          -- kind: direct | everyone | here
read_state (user_id, channel_id, last_read_message_id, updated_at)
```

- Messages are returned joined with their author's username.
- Seed: one text channel `#general` and one voice channel `general`, both marked permanent.
- DMs: `type = 'dm'` channels with canonical name `u:<min_id>:<max_id>`, resolved to the peer's username for each participant.
- Uploaded media: random names, raster images and mp4/webm video only (no SVG/HTML), served with `nosniff` and Range support, so video streams and seeks.

## Behavior

- **Channels:** seeded (`#general` text, `general` voice, both permanent) plus on-demand 1-on-1 DMs opened by clicking a user. Text and voice channels can be created and deleted from the sidebar; permanent channels cannot be deleted, and a voice channel cannot be deleted while someone is in it. When `IRVC_TRUSTED_USERS` is set, only the users it lists can create or delete a channel; everyone else gets 403 and sees no control for either. Ordered by `position`.
- **Group chats:** any user starts one by picking two or more other users; the trusted-users list does not apply. It has no name of its own: each member sees it by the other members' usernames, and two chats may have the same members. Messages, edits, deletes, reactions, pins, previews, typing, unread counts and the events about the chat reach its members and nobody else. Any member can add a user, who sees the whole history, already read. A member can leave, which drops their read state; nobody can remove another member. When the last member leaves, the chat and its messages are deleted. A group chat cannot be deleted like a channel, and has no calls: a voice token and a ring are refused. New chats, new members and leaves reach members live, and the shown name changes with the members.
- **Text:** GFM markdown; single newlines are hard breaks. Messages persist; live append over WS. Rendered as timestamp, author, content.
- **History:** a channel opens on its newest 100 messages. Scrolling to the top loads the page above; a loaded page keeps the reader looking at the same messages.
- **Mentions:** the server records mentions when a message is sent: `@username` for that user, `@everyone` for every user who can see the channel, `@here` for those of them online at that moment. A whole word, case-insensitive; `@everyone` and `@here` always mean the two group kinds, even if a user has that name. Any user can write them. One record per message and user, keeping the most specific kind: direct, then everyone, then here. The author is never mentioned by their own message, and a `/me` action records none. Editing a message works them out again with who is online then; deleting the message or its channel removes them. `/mentions` returns the caller's mentions, newest first, paged like history. A mention is unread while its message is newer than the user's `read_state` for that channel, and a user never gets one from a channel they can no longer see. The sidebar's mentions entry counts the unread ones and opens a view listing them with author, channel, time and body; clicking one opens its channel, and a new mention shows up live. While that view is open no channel counts as being read. A message with `@everyone` or `@here` is tinted like a direct mention for every reader but its author, going by the text. Each text channel and group chat has "mute @everyone" and "mute @here" toggles, device-local, which leave that kind out of the view, the badge and the tint; direct mentions cannot be muted. Typing `@` opens an autocomplete that also offers `everyone` and `here`.
- **Unread:** `read_state` stores each user's last-read message per channel; `/channels` returns the count of newer messages by others. Opening a channel marks it read, so the count survives reload and is shared across devices.
- **Commands:** `/me <action>` renders an emote as `* user action`; `/collapse` hides media in the current channel; `/gif [query]` opens a picker with the top Giphy results (trending when no query) to insert one. The gif picker is disabled without `IRVC_GIPHY_API_KEY`.
- **Media:** pasted or attached, uploaded, rendered inline. Images open in a click-to-zoom dialog; video renders as a player capped to the image size, showing its first frame as a thumbnail. Collapsible per message or channel-wide. Gifs from Giphy can also be inserted with the gif picker.
- **Voice:** joining a voice channel connects to its LiveKit room (`voice-<id>`). Not persisted, not recorded. Occupants are visible to everyone without joining.
- **Calls in DMs:** a DM holds a 1-on-1 voice or video call. It reuses the voice-token path — a DM call mints a token for the DM's own room — so a call is the same LiveKit machinery as a voice channel, attached to the DM instead. Starting one rings the peer with a slow repeating `beep()` (toggleable in settings) and signals them over the WS. Only one capture at a time, so starting a DM call leaves any voice channel first. The call pane is a horizontal split: peers' cameras fill the top, the DM's text shrinks to the bottom quarter.
- **Screen share:** any participant may publish a screen share (with tab or system audio) into the room. It is not persisted and not recorded. Shares are visible only to participants, not to the rest of the server. Share audio plays through the normal audio path, so deafen and per-peer volume apply.
- **Voice controls:** mute, deafen, camera on/off, per-peer volume, mic/speaker device, quality preset, echo cancellation, noise suppression, auto gain, voice isolation, level-based noise gate, join/leave tone, ring tone, start/stop screen share. Deafen still only silences incoming audio locally; its state is shared, nothing else.
- **Presence:** a user is online while their WS connection is up; otherwise offline. Voice occupancy rides along with presence, and so does each occupant's mute/deafen state, so everyone sees who cannot hear or be heard without joining the call. A user with several connections counts as muted or deafened only when all of them are. No invisible mode.
- **Settings:** colors, font size, and voice preferences are client-side (device-local). Voice occupancy is server-side only.

## Frontend

- React, modern. oxlint + oxfmt. Tailwind, LiveKit client. Mobile-first: the layout is built for narrow screens and widens from there.
- **Style system.** One set of semantic tokens (`src/index.css`) names every role the UI
  uses: background, sidebar, panels, text, muted, faint, borders, accent, accent text,
  danger. Palettes set those variables; user overrides replace them; components only ever
  reference the roles. The shared vocabulary on top (`src/ui`) is buttons, inputs, fields,
  toggles, menus and lists — feature code composes those instead of inventing new Tailwind
  recipes, so the UI stays consistent by construction.
- **Theming.** One path from a theme to the colors: a fruit definition (background,
  foreground and 16 ANSI colors, the same shape as the terminal schemes in `fruit/`) is
  expanded into the palette tokens. The built-ins, `80s-nicotine` (sepia, default) and
  `tuxedo` (grayscale), are fruit definitions too (`src/lib/fruit.ts`), one per mode, so
  they are not special: any color can be overridden per light/dark mode from the settings
  pane and is stored with the rest of the preferences. Mode, palette and overrides are
  applied before first paint.
- **No hover-only interactions.** Anything interactive is visible and reachable by tap and
  keyboard: per-message actions open from an always-present `⋯`, channel actions from a
  `⋯` menu, and the selected message's actions appear in a contextual bar above the
  composer. Hover only ever adds a colour change.
- Layout:
  - Left sidebar: the mentions entry (with its unread badge), text channels, voice channels
    (with occupants), DMs and group chats together (a control there starts a group chat; each
    one has a menu with its members, add and leave), then users (online/offline). Text channels
    and group chats carry the two mute toggles in their menu. Fixed on desktop, a drawer with a
    scrim on mobile.
  - Focus pane: chat for the selected text channel or DM, a DM call, the mentions view, the settings pane, or a screen share.
  - Header: sidebar toggle (mobile), current channel, channel actions.
  - Voice bar: whenever you are in a call — docked in the sidebar on desktop, at the bottom
    of the screen on mobile — with mute, deafen, camera, screen share, leave, participants
    and per-peer volume (from the participant's own menu).
- Settings pane: mode, palette, per-role colours, text size, sounds (join/leave, ringing), voice-activation
  meter/threshold, devices, quality (audio and screen share), mic processing.

## Config

Secrets from shell env, `IRVC_*`:

```
IRVC_LISTEN_ADDR
IRVC_DB_PATH
IRVC_SESSION_SECRET     required to run
IRVC_LIVEKIT_URL        browser-facing
IRVC_LIVEKIT_API_KEY
IRVC_LIVEKIT_SECRET
IRVC_MEDIA_DIR          uploaded media storage
IRVC_MAX_UPLOAD         max upload bytes
IRVC_GIPHY_API_KEY      Giphy API key; the gif picker is disabled without it
IRVC_TRUSTED_USERS      comma-separated usernames; everyone is trusted when unset
```

LiveKit key/secret must match the LiveKit server config and ours. Voice is disabled when the LiveKit vars are unset.

Flags exist for the address, DB, media dir, upload size and LiveKit URL; secrets stay environment-only. `irvc invite` creates an invite and prints a `/join?token=...` link; `irvc --gen-secret` prints a random session secret. A Makefile wraps build/test/fmt for Go and npm.

## Deployment

Bare Linux, no Docker. README lists system-level deps. Services start on boot and restart on crash (systemd). See `DEPLOY.md` for the runbook.
