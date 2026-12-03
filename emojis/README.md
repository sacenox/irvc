# Custom emoji packs

* source directory: https://slackmojis.com/
* run `node emojis/fetch.mjs` once to download a local starter pack with attribution

Downloaded image files and `CREDITS.json` are gitignored, matching `fruit/`. `irvc` loads any `.png`, `.gif`, `.jpg`, `.jpeg`, or `.webp` files in this directory automatically (`--emoji-dir` / `IRVC_EMOJI_DIR`), and trusted users can also upload custom emojis directly in Settings.

## One-time download

`fetch.mjs` fetches the public `https://slackmojis.com/emojis.json` catalog once and downloads files sequentially with pacing so it does not stress upstream:

```sh
node emojis/fetch.mjs --limit 40 --delay-ms 1000
```

Flags:

* `--out DIR`: destination directory (default `emojis`)
* `--limit N`: maximum new files to download (default `50`)
* `--delay-ms MS`: pause between image requests, minimum `500` (default `1000`)
* `--category NAME`: optional case-insensitive category filter (such as `Meme` or `Party Parrot`)
* `--catalog PATH`: read a previously saved `emojis.json` file instead of fetching it again
* `--dry-run`: print planned downloads without writing files

Each download is credited in `CREDITS.json` with its creator and source (`https://slackmojis.com/`). Existing files are skipped on re-runs.
