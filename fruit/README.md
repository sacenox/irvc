# External themes

* derived from https://github.com/mbadolato/iTerm2-Color-Schemes/tree/master/yaml
* place `.yml` files in this directory (gitignored) and run `npm run schemes` in `web/` to rebuild `web/src/lib/schemes.json`

The built-in themes are fruit definitions too, but they are not files: they live
in `web/src/lib/fruit.ts` and are defaults only.

`web/scripts/schemes.mjs` reads `background`, `foreground`, and `color_01`
through `color_16` from each `.yml` file (using the
[Gogh](https://github.com/Gogh-Co/Gogh/) / iTerm2-Color-Schemes YAML format)
and ignores any optional extra keys.
