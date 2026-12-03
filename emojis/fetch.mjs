#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const CATALOG_URL = "https://slackmojis.com/emojis.json";
const MAX_BYTES = 256 * 1024;
const MIN_DELAY_MS = 500;
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,30}[a-z0-9]$/;
const ALLOWED_EXTS = new Set([".png", ".gif", ".jpg", ".jpeg", ".webp"]);

function parseArgs(argv) {
  const opts = {
    out: "emojis",
    limit: 50,
    delayMs: 1000,
    category: "",
    catalog: "",
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") {
      opts.dryRun = true;
    } else if (a === "--out" && argv[i + 1]) {
      opts.out = argv[++i];
    } else if (a === "--limit" && argv[i + 1]) {
      opts.limit = Math.max(1, Number.parseInt(argv[++i], 10) || 50);
    } else if (a === "--delay-ms" && argv[i + 1]) {
      opts.delayMs = Math.max(MIN_DELAY_MS, Number.parseInt(argv[++i], 10) || 1000);
    } else if (a === "--category" && argv[i + 1]) {
      opts.category = argv[++i].toLowerCase();
    } else if (a === "--catalog" && argv[i + 1]) {
      opts.catalog = argv[++i];
    } else if (a === "--help" || a === "-h") {
      console.log(
        "usage: node emojis/fetch.mjs [--out emojis] [--limit 50] [--delay-ms 1000] [--category NAME] [--catalog FILE] [--dry-run]",
      );
      process.exit(0);
    } else {
      console.error(`unknown argument: ${a}`);
      process.exit(2);
    }
  }
  return opts;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sanitizeName(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 32);
}

function imageExt(imageUrl) {
  try {
    const pathname = new URL(imageUrl).pathname.toLowerCase();
    const ext = extname(pathname);
    return ALLOWED_EXTS.has(ext) ? ext : "";
  } catch {
    return "";
  }
}

async function loadCatalog(catalogPath) {
  if (catalogPath) {
    return JSON.parse(readFileSync(catalogPath, "utf8"));
  }
  const resp = await fetch(CATALOG_URL, {
    headers: { "User-Agent": "irvc-emoji-fetch/1.0" },
  });
  if (!resp.ok) {
    throw new Error(`fetch catalog failed: HTTP ${resp.status}`);
  }
  return resp.json();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = resolve(opts.out);
  const creditsPath = join(outDir, "CREDITS.json");
  const credits = existsSync(creditsPath) ? JSON.parse(readFileSync(creditsPath, "utf8")) : {};

  const catalog = await loadCatalog(opts.catalog);
  if (!Array.isArray(catalog)) {
    throw new Error("catalog must be a JSON array");
  }

  if (!opts.dryRun) {
    mkdirSync(outDir, { recursive: true });
  }

  let downloaded = 0;
  let skipped = 0;
  for (const item of catalog) {
    if (downloaded >= opts.limit) break;
    const catName = String(item?.category?.name || "");
    if (opts.category && catName.toLowerCase() !== opts.category) continue;
    const name = sanitizeName(item?.name);
    if (!NAME_RE.test(name)) continue;
    const ext = imageExt(item?.image_url);
    if (!ext) continue;
    const filename = `${name}${ext}`;
    const dest = join(outDir, filename);
    if (existsSync(dest)) {
      skipped++;
      continue;
    }
    if (opts.dryRun) {
      console.log(`would fetch :${name}: -> ${filename} (${catName || "uncategorized"})`);
      downloaded++;
      continue;
    }

    if (downloaded > 0) {
      await sleep(opts.delayMs);
    }

    const resp = await fetch(item.image_url, {
      headers: { "User-Agent": "irvc-emoji-fetch/1.0" },
    });
    if (resp.status === 429 || resp.status >= 500) {
      console.error(`stopping politely after HTTP ${resp.status} for :${name}:`);
      break;
    }
    if (!resp.ok) {
      console.error(`skipping :${name}: HTTP ${resp.status}`);
      continue;
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_BYTES) {
      console.error(`skipping :${name}: size ${buf.length} bytes exceeds ${MAX_BYTES}`);
      continue;
    }
    writeFileSync(dest, buf);
    credits[name] = {
      file: filename,
      credit: String(item?.credit || "unknown"),
      category: catName,
      source: "https://slackmojis.com/",
      url: String(item.image_url),
    };
    downloaded++;
    console.log(`saved :${name}: (${buf.length} B)`);
  }

  if (!opts.dryRun) {
    writeFileSync(creditsPath, JSON.stringify(credits, null, 2) + "\n");
  }
  console.log(`done: ${downloaded} downloaded, ${skipped} already present`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
