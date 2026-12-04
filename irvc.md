# irvc design

Private, self-hosted text, voice, and video chat for 4 to 6 people on one Linux VPS. No data gathering, full ownership.

## Out of scope

- Clustering and multi-node deployments.
- Call recording, video outside 1-on-1 DM calls, and group calls.
- Naming a group chat, removing another member, and group admins.
- Message search.
- Desktop or push notifications, notification sounds, and jumping from a mention to an unloaded history page.
- Reserving the usernames `everyone` and `here`.
- Email, OAuth, passkeys, automated backups, and self-service password reset.

## Architecture

One host runs three processes:

- **Go server (`irvc`)** serves the built frontend from `web/dist` and owns the HTTP API, auth, WebSocket chat and presence, media storage, link previews, LiveKit token minting, and SQLite.
- **LiveKit** carries voice, DM video calls, and screen shares. Its media ports are exposed directly without a proxy.
- **Caddy** terminates TLS for the web app and proxies WebSocket signaling to LiveKit.

Boundaries:
- Text chat, reactions, pins, replies, threads, and presence run over our WebSocket and SQLite. LiveKit is not involved.
- Voice, DM calls, and screen shares run through LiveKit and are ephemeral. The Go server mints short-lived HS256 tokens and never dials LiveKit.
- Media lives on disk under the media directory and is served by Go with `nosniff` and HTTP Range support.
- Link previews fetch the first non-embed URL once on the server. Dial-time IP validation blocks private and loopback addresses across redirects and DNS resolution, and preview thumbnails are copied into local media storage so viewers never contact linked hosts.

## Auth and trust

- Invites are single-use tokens with a 14-day expiry. Revoking an invite deletes its row.
- Passwords use argon2id. Sessions use a 30-day server-side row and an HMAC-signed cookie (`HttpOnly`, `Secure`, `SameSite=Lax`).
- Login and invite-claim endpoints are rate-limited per IP.
- Bot accounts have an empty password hash and authenticate with `irvc_` bearer tokens stored as SHA-256 hashes.
- When `IRVC_TRUSTED_USERS` is set, only listed users can create or delete channels and upload custom emojis. Everyone else receives 403. Group chat creation and membership do not check the trusted list.

## Invariants

- **Channels.** Seeded `#general` text and `general` voice channels are permanent and cannot be deleted. A voice channel cannot be deleted while occupied.
- **Group chats.** Any user can start a group chat with two or more others. Group chats have no custom name, refuse calls, and scope all events and messages to members. Any member can add users or leave, and nobody can remove another member. When the last member leaves, the chat and its messages are deleted.
- **Replies and threads.** Inline replies and threads stay within one channel. Threads are single-level. A reply inside a thread attaches to the root message and cannot start a nested thread.
- **Mentions.** Sending or editing a message records at most one mention per message and user, keeping the highest priority kind (`direct`, `everyone`, `here`). Authors are never mentioned by their own message, `/me` actions record no mentions, and users never receive mentions from channels they cannot access. Direct mentions cannot be muted. `@everyone` and `@here` mutes are device-local.
- **Presence and voice.** A user is online while at least one WebSocket connection is open. Voice occupancy and mute or deafen state are tracked per connection and broadcast to everyone. A user with multiple connections counts as muted or deafened only when every connection reports that state. Deafen silences incoming audio locally.
- **Media and emojis.** Uploads accept raster images and mp4 or webm video only, never SVG or HTML. Custom emojis merge local pack files and database uploads, and disabling `IRVC_CUSTOM_EMOJIS` turns off both server-wide.

## Frontend boundaries

- Mobile-first React and Tailwind app in `web/`.
- Semantic color tokens live in `web/src/index.css`. Built-in themes and terminal schemes expand through one pipeline (`web/src/lib/fruit.ts`, `web/src/lib/scheme.ts`) and apply before first paint. Components in `web/src/components/` and `web/src/views/` use semantic tokens and `web/src/ui/` primitives, never raw color literals.
- No hover-only interactions. Every action stays reachable by tap and keyboard.
- Theme, color overrides, text size, sounds, mention mutes, and voice preferences stay device-local. Read cursors, pins, reactions, and voice occupancy live on the server.

## State and deployment

The SQLite database (WAL mode with `busy_timeout` and `foreign_keys`) and the media directory hold all persistent state. Production runs on bare Linux with systemd. See [README.md](README.md) for flags, environment variables, and setup steps.
