import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRendererDir = path.join(rootDir, "src", "renderer");
const distRendererDir = path.join(rootDir, "dist", "renderer");

fs.mkdirSync(distRendererDir, { recursive: true });

for (const entry of fs.readdirSync(srcRendererDir, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  if (!entry.name.endsWith(".html") && !entry.name.endsWith(".css")) continue;
  fs.copyFileSync(
    path.join(srcRendererDir, entry.name),
    path.join(distRendererDir, entry.name),
  );
}

const fontPackages = [
  { pkg: "@fontsource-variable/figtree", out: "figtree" },
  { pkg: "@fontsource-variable/jetbrains-mono", out: "jetbrains-mono" },
];

for (const { pkg, out } of fontPackages) {
  const pkgDir = path.join(rootDir, "node_modules", pkg);
  const outDir = path.join(distRendererDir, "fonts", out);
  fs.mkdirSync(outDir, { recursive: true });
  fs.copyFileSync(path.join(pkgDir, "index.css"), path.join(outDir, "index.css"));
  fs.cpSync(path.join(pkgDir, "files"), path.join(outDir, "files"), { recursive: true });
}

const srcAssetsDir = path.join(rootDir, "assets");
const distAssetsDir = path.join(rootDir, "dist", "assets");
fs.mkdirSync(distAssetsDir, { recursive: true });
fs.cpSync(srcAssetsDir, distAssetsDir, { recursive: true });
