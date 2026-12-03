# Internet Relay Voice Chat

> A WebRTC powered text and voice chat.

Discord, Slack, and other chat and voice applications are expensive or gather user data.
With the lack of ownership of data, and more and more "enshitification" of these platforms,
the need is rising for a private self hosted instance of this.

This is ours.

## Docs

- `README.md` — what it does, quick start, running it on a server, configuration.
- `irvc.md` — design.
- `deploy/dev/README.md` — local dev stack (Podman).

## Dev

`deploy/dev/` runs the whole thing locally in containers: `podman-compose up
-d --build`, then <http://localhost:8080>. The container serves the built
frontend; run `npm run dev` in `web/` for HMR. Details in
`deploy/dev/README.md`.

`podman-compose up -d --build` does not recreate the container when only the
built image changes, so it can keep serving a stale frontend. After changing
code, recreate with `podman-compose up -d --force-recreate` (and rebuild the
image with `podman-compose build --no-cache` if the build itself is cached).

Run `python3 scripts/qa_stress.py --out-dir /tmp/irvc-qa` to run the adversarial
browser stress and regression suite against a throwaway local server using
`agent-browser`.
