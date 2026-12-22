# irvc design

Private, self-hosted text, voice, and video chat for 4 to 6 people on one Linux VPS. No data gathering, full ownership.

## Out of scope

- Clustering and multi-node deployments.
- Call recording, video outside 1-on-1 DM calls, and group calls.
- Naming a group chat, removing another member, and group admins.
- Desktop or push notifications, notification sounds, and jumping from a mention to an unloaded history page.
- Reserving the usernames `everyone` and `here`.
- OAuth, passkeys, automated backups, and non-recovery email (notifications, digests, or invites).

## Architecture

One host runs three processes:

- **Go server (`irvc`)** serves the built frontend from `web/dist` and owns the HTTP API, auth, WebSocket chat and presence, full-text search, file and media storage, link previews, LiveKit token minting, and SQLite.
- **LiveKit** carries voice, DM video calls, and screen shares. Its media ports are exposed directly without a proxy.
- **Caddy** terminates TLS for the web app and proxies WebSocket signaling to LiveKit.

Boundaries:
- Text chat, search, reactions, pins, replies, threads, channel topics, user statuses, and presence run over our WebSocket and SQLite (with FTS5 for message search). LiveKit is not involved.
- Voice, DM calls, and screen shares run through LiveKit and are ephemeral. The Go server mints short-lived HS256 tokens and never dials LiveKit.
- Uploaded files live on disk under the media directory behind auth and are served by Go with `nosniff` and HTTP Range support. Sniffed raster images (`png`, `jpg`, `gif`, `webp`) and `mp4`/`webm` videos with matching extensions serve inline; all other uploads serve as `application/octet-stream` with `Content-Disposition: attachment`.
- Link previews fetch the first non-embed URL once on the server. Dial-time IP validation blocks private and loopback addresses across redirects and DNS resolution, and preview thumbnails are copied into local media storage so viewers never contact linked hosts.
- Frontend updates are tracked by hashing `web/dist/index.html` into a build ID sent on WebSocket `presence` and `pong` events; clients auto-reload when idle or show a reload prompt when busy.

## Auth and trust

- Invites are single-use tokens with a 14-day expiry, created via the CLI or by any logged-in user.
- Passwords use argon2id. Sessions use a 30-day server-side row and an HMAC-signed cookie (`HttpOnly`, `Secure`, `SameSite=Lax`).
- Login, invite-claim, and account-recovery endpoints are rate-limited per IP.
- Every human user can generate or rotate a hashed single-use recovery code in per-server settings (shown once, consumed on use). When both `IRVC_RESEND_API_KEY` and `IRVC_EMAIL_FROM` are set, users can also configure an optional recovery email and request short-lived single-use recovery codes via Resend; email is used strictly for account recovery and hidden in the UI when unconfigured. Completing recovery updates the password, invalidates existing sessions, and reactivates inactive accounts.
- Accounts that have not logged in for 28 days (4 weeks) are marked inactive and their sessions are cleared in the same transaction. Inactive users cannot use existing sessions and are hidden from the people list (while preserving existing DMs, group memberships, history, and search author filtering) until they log in again.
- Bot accounts have an empty password hash and authenticate with `irvc_` bearer tokens stored as SHA-256 hashes. Connected bots stay active while online and reactivate on bearer authentication.
- When `IRVC_TRUSTED_USERS` is set, only listed users can create or delete channels and upload or delete custom emojis. Everyone else receives 403. Group chat creation, group membership, and channel topics do not check the trusted list.

## Invariants

- **Channels.** Seeded `#general` text and `general` voice channels are permanent and cannot be deleted. A voice channel cannot be deleted while occupied. Any member can set a single-line topic (up to 256 characters) on text channels and group chats.
- **Group chats.** Any user can start a group chat with two or more others. Group chats have no custom name, refuse calls, and scope all events and messages to members. Any member can add users or leave, and nobody can remove another member. When the last member leaves, the chat and its messages are deleted.
- **Replies and threads.** Inline replies and threads stay within one channel. Threads are single-level. A reply inside a thread attaches to the root message and cannot start a nested thread. Channel feeds return top-level messages only, while thread lists order threads by latest reply.
- **Search.** Full-text search uses SQLite FTS5 kept in sync via triggers, with case-insensitive substring filtering for punctuation and non-token characters. Search covers top-level and thread messages, supports channel and author filters, and strictly scopes results to channels, DMs, and group chats the caller can access.
- **Mentions.** Sending or editing a message records at most one mention per message and user, keeping the highest priority kind (`direct`, `everyone`, `here`). Authors are never mentioned by their own message, `/me` actions record no mentions, and users never receive mentions from channels they cannot access. Direct mentions cannot be muted. `@everyone` and `@here` mutes are stored per user and channel on the server, apply to unread mention counts, and sync across the user's devices.
- **Presence and voice.** A user is online while at least one WebSocket connection is open, and users can set a single-line status (up to 120 characters) broadcast via presence. Voice occupancy and mute or deafen state are tracked per connection and broadcast to everyone. A user with multiple connections counts as muted or deafened only when every connection reports that state. Deafen silences incoming audio locally.
- **Files, media, and emojis.** General uploads accept any file type up to `IRVC_MAX_UPLOAD`, preserving detected raster image and `mp4`/`webm` extensions for inline display and sanitizing all other extensions (preserving compound `.tar.*` archives and falling back to `.bin` for missing, invalid, or spoofed media extensions) so non-media files always download safely without executing on the irvc origin. Custom emoji uploads accept raster images (`png`, `jpg`, `gif`, `webp`) up to 256 KB only. Custom emojis merge local pack files and database uploads, and disabling `IRVC_CUSTOM_EMOJIS` turns off both server-wide.

## Frontend boundaries

- Mobile-first React and Tailwind app in `web/`.
- Semantic color tokens live in `web/src/index.css`. Built-in themes and terminal schemes expand through one pipeline (`web/src/lib/fruit.ts`, `web/src/lib/scheme.ts`) and apply before first paint. Components in `web/src/components/` and `web/src/views/` use semantic tokens and `web/src/ui/` primitives, never raw color literals.
- No hover-only interactions. Every action stays reachable by tap and keyboard.
- Theme, color overrides, UI and code fonts, text size, typing, preview and emoji toggles, join and ring sounds, hidden DMs, and mention mutes are stored on the server and sync live across a user's open clients. The desktop app, which shares one appearance across several servers, keeps appearance and chat preferences device-local and syncs hidden DMs and mention mutes. The web client caches theme and typography locally so they apply before first paint.
- Hardware, layout, and session preferences (microphone and speaker, noise gate, audio processing, screen share quality, deafen, per-person volume, thread panel width, collapsed media and previews, last channel) stay device-local. Read cursors, pins, reactions, topics, user statuses, inactivity flags, and voice occupancy live on the server.
- A channel is marked read only while it is on screen in a visible window and scrolled to the newest message.

## State and deployment

The SQLite database (WAL mode with `busy_timeout` and `foreign_keys`) and the media directory hold all persistent state. Production runs on bare Linux with systemd. See [README.md](README.md) for flags, environment variables, and setup steps.
