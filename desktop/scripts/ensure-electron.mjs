import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const candidates = [
  path.join(desktopDir, "..", "node_modules", "electron"),
  path.join(desktopDir, "node_modules", "electron"),
];

const electronDir = candidates.find((dir) => fs.existsSync(path.join(dir, "install.js")));
if (!electronDir) {
  process.exit(0);
}

const pathFile = path.join(electronDir, "path.txt");
if (fs.existsSync(pathFile)) {
  const binaryRel = fs.readFileSync(pathFile, "utf8").trim();
  if (binaryRel && fs.existsSync(path.join(electronDir, "dist", binaryRel))) {
    process.exit(0);
  }
}

execFileSync(process.execPath, [path.join(electronDir, "install.js")], { stdio: "inherit" });
