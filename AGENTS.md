# irvc

## Docs

- [README.md](README.md): setup, deployment, and configuration.
- [irvc.md](irvc.md): design intent, invariants, and architecture.
- [deploy/dev/README.md](deploy/dev/README.md): local Podman dev stack.

## Checks

Run the check suite before committing:

    make check

Run the browser stress and regression suite against a throwaway local server using `agent-browser`:

    python3 scripts/qa_stress.py --out-dir /tmp/irvc-qa

## Podman dev stack

`deploy/dev/` runs the server and LiveKit in Podman (`podman-compose up -d --build`, then <http://localhost:8080>).

`podman-compose up -d --build` does not recreate the container when only the built image changes, so it can keep serving a stale frontend. After changing code, run:

    podman-compose up -d --force-recreate

Use `podman-compose build --no-cache` if the image layer is cached. Run `npm run dev` in `web/` for frontend HMR.
