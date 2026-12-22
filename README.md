# irvc

Internet Relay Voice Chat. A self-hosted text, voice and video chat server for
a small group of people. It sits somewhere between IRC and Discord.

Discord, Slack, and other chat and voice applications are expensive or gather
user data. irvc is one Go binary and one SQLite file on a server you own.

[![irvc in use: real-time chat, threads, search, LiveKit voice and screen share, video calls, Tuxedo and 357+ themes, desktop and mobile](docs/showcase.webp)](docs/showcase.mp4)

The same 50 seconds as a video you can pause: [docs/showcase.mp4](docs/showcase.mp4).

## What it does

- **Text.** Channels with topics, 1-on-1 DMs, and private group chats.
  Markdown, code blocks, link previews, inline replies, threads (with a threads
  view, resizable panel, and full-view mode), Unicode and custom emoji
  reactions, pins, user status messages, editing and deleting. History loads as
  you scroll, and unread counts follow you across devices: reading on one
  clears the others.
- **Search.** Full-text message search across channels, DMs, groups, and
  threads, filterable by channel and author, with jump to message.
- **Mentions.** `@name`, `@everyone` and `@here`, with a view that lists yours.
  You can mute `@everyone` and `@here` per channel, on all your devices.
- **Files and media.** Attach, paste, or drop any file into a message. Images
  and videos render inline; other files serve as safe downloads. With a Giphy
  key, `/gif` and the GIF picker search for one.
- **Voice.** Voice channels you join with one click. Mute, deafen, per-person
  volume, a noise gate, and noise suppression. You see who is in a channel
  before you join it.
- **Video and screen share.** 1-on-1 voice and video calls inside a DM, with a
  ring. Share a screen, with its audio, into any call.
- **Themes.** Dark and light modes, built-in and terminal color palettes, your
  own colors for every role, UI and code font choices, and a 13px to 22px text
  size slider. Your appearance and chat preferences follow your account in the
  web app.
- **Accounts.** Invite only. Each invite link works once and expires in 14
  days. Bot accounts can be created via the CLI with bearer tokens. Every user
  can generate a single-use recovery code in server settings, and optionally
  add a recovery email when Resend is configured. Accounts that have not logged
  in for 4 weeks are marked inactive and hidden from the people list until they
  log in again. An optional list of trusted users limits who creates and
  deletes channels and manages uploaded custom emojis.

It is built for a handful of friends on one small server. There is no
federation, and video calls are 1-on-1 only. Email is optional and used
strictly for account recovery.

## Quick start

You need Go 1.27 or newer, and Node. We build with Node 26.

1. Build the server and the web app.

       git clone https://github.com/sacenox/irvc.git
       cd irvc
       make

2. Make a session secret. Keep it, because changing it logs everyone out.

       export IRVC_SESSION_SECRET=$(./irvc --gen-secret)

3. Create an invite for yourself. It prints a `/join?token=...` path.

       ./irvc invite

4. Start the server.

       ./irvc

5. Open `http://localhost:8080` followed by the path from step 3, and pick a
   username and a password.

Text chat works now. Run `./irvc invite` again for each person you add, or use
the invite button in the app.

Use `localhost`, not a LAN address. The session cookie is marked `Secure`,
and browsers accept that over plain HTTP only on the local machine.

### Add voice and video

Calls run through [LiveKit](https://github.com/livekit/livekit), an open
source WebRTC server. irvc only signs the tokens.

1. Download `livekit-server` from the
   [LiveKit releases](https://github.com/livekit/livekit/releases).

2. Write `livekit.yaml`. The secret needs 32 characters or more.

       port: 7880
       rtc:
         tcp_port: 7881
         udp_port: 7882
         use_external_ip: false
       keys:
         irvc: <a long random secret>

3. Start it.

       livekit-server --config livekit.yaml

4. Restart irvc with three more variables. The secret is the one from step 2.

       export IRVC_LIVEKIT_URL=ws://localhost:7880
       export IRVC_LIVEKIT_API_KEY=irvc
       export IRVC_LIVEKIT_SECRET=<the same secret>
       ./irvc

Voice channels and DM calls now connect.

### Or run it in containers

`deploy/dev` builds irvc and runs it beside LiveKit with one command. It needs
Podman and `podman-compose`.

    cd deploy/dev
    podman-compose up -d --build

Open <http://localhost:8080> and log in as one of the test users in
[deploy/dev/README.md](deploy/dev/README.md). This stack is for trying irvc
and for development. Its accounts and secrets are public, so don't put it on
the internet.

## Put it on a server

Away from `localhost`, browsers only allow a microphone, a camera and the
session cookie over HTTPS, so a real server needs a domain and TLS. This is the setup we run: irvc,
LiveKit and [Caddy](https://caddyserver.com) on one Linux host, with systemd.

1. Point two names at the host, such as `chat.example.com` and
   `livekit.example.com`.

2. Open the firewall for TCP `80`, `443` and `7881`, and UDP `50000-60000`.
   The last two carry the call media, and nothing proxies them.

3. Let Caddy terminate TLS for both names.

       chat.example.com {
       	reverse_proxy 127.0.0.1:8080
       }

       livekit.example.com {
       	reverse_proxy 127.0.0.1:7880
       }

   Keep the proxy on the same host. irvc only trusts `X-Forwarded-For` from
   loopback, so behind a remote proxy every user shares one login rate limit.

4. Give LiveKit a port range and let it advertise the host's public address.

       port: 7880
       rtc:
         tcp_port: 7881
         port_range_start: 50000
         port_range_end: 60000
         use_external_ip: true
       keys:
         irvc: <a long random secret>

5. Put the configuration in a file only root can read, such as
   `/etc/irvc.env`.

       IRVC_LISTEN_ADDR=127.0.0.1:8080
       IRVC_SESSION_SECRET=<output of ./irvc --gen-secret>
       IRVC_LIVEKIT_URL=wss://livekit.example.com
       IRVC_LIVEKIT_API_KEY=irvc
       IRVC_LIVEKIT_SECRET=<the secret from step 4>

6. Run irvc under systemd. It serves `web/dist` and writes `irvc.db` and
   `media/` relative to its working directory, so point that at the checkout.

       [Unit]
       Description=irvc
       After=network-online.target
       Wants=network-online.target

       [Service]
       WorkingDirectory=/srv/irvc
       ExecStart=/srv/irvc/irvc
       EnvironmentFile=/etc/irvc.env
       User=irvc
       Restart=on-failure

       [Install]
       WantedBy=multi-user.target

   Run `livekit-server --config /etc/livekit.yaml` the same way.

`irvc.db` and the `media` directory are the only state. Back up both.

## Configuration

irvc reads its configuration from the environment.

| Variable | Default | Meaning |
| --- | --- | --- |
| `IRVC_SESSION_SECRET` | none | Required. Signs the session cookies. |
| `IRVC_LISTEN_ADDR` | `:8080` | Address to listen on. |
| `IRVC_DB_PATH` | `irvc.db` | The SQLite file. |
| `IRVC_MEDIA_DIR` | `media` | Where uploads are stored. |
| `IRVC_EMOJI_DIR` | `emojis` | Directory of local custom emoji images (see [emojis/README.md](emojis/README.md)). |
| `IRVC_CUSTOM_EMOJIS` | `true` | Enables custom emojis server-wide (`false` disables pack and upload emojis). |
| `IRVC_MAX_UPLOAD` | `67108864` | Largest upload, in bytes (64 MiB). If running behind a reverse proxy with a request body cap (such as nginx `client_max_body_size` or Caddy `request_body`), allow at least slightly more than `IRVC_MAX_UPLOAD`. |
| `IRVC_LIVEKIT_URL` | none | The LiveKit URL the browser connects to. |
| `IRVC_LIVEKIT_API_KEY` | none | Must match a key in `livekit.yaml`. |
| `IRVC_LIVEKIT_SECRET` | none | Must match that key's secret. |
| `IRVC_GIPHY_API_KEY` | none | Turns on `/gif` and the gif picker. |
| `IRVC_RESEND_API_KEY` | none | Resend API key. Together with `IRVC_EMAIL_FROM`, enables optional email account recovery. |
| `IRVC_EMAIL_FROM` | none | Sender address for account recovery emails (for example `irvc <noreply@mail.example.com>`). |
| `IRVC_TRUSTED_USERS` | none | Comma-separated usernames. Only they create and delete channels and upload or delete custom emojis. Unset means everyone can. |

Voice and video are off until the three LiveKit variables are set. Email
account recovery stays off and hidden in the UI until both
`IRVC_RESEND_API_KEY` and `IRVC_EMAIL_FROM` are set; recovery codes remain
available regardless.

The address (`--listen`), database (`--db`), media directory (`--media-dir`),
emoji directory (`--emoji-dir`), custom emoji toggle (`--custom-emojis`),
upload size (`--max-upload`), LiveKit URL (`--livekit-url`), and recovery
sender address (`--email-from`) also have flags. Run `./irvc --help` for flags
and CLI commands (`invite`, `bot`, `email`).

## Development

    make          # build the server and the web app
    make check    # gofmt, go vet, go test -race, tsc, oxlint, hygiene check
    make test     # go test, and the npm tests if there are any
    make fmt      # goimports, oxfmt and oxlint

The server is the Go files in the repo root. The web app is React and
TypeScript in `web/`, and the built `web/dist` is served by the Go process.
For hot reload, run `npm run dev` in `web/`. Vite proxies `/api` to `:8080`.

[deploy/dev](deploy/dev/README.md) is a full local stack in containers, with
LiveKit and six test users. [irvc.md](irvc.md) is the design document.
[fruit/README.md](fruit/README.md) explains how to add color schemes.
[emojis/README.md](emojis/README.md) explains how to populate a local custom emoji pack.

## License

[MIT](LICENSE.md).
