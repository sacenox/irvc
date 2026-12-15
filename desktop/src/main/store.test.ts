import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { DesktopTheme } from "../shared/ipc";
import { DesktopStore, resolveStatePath } from "./store";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "irvc-desktop-store-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("DesktopStore", () => {
  it("initializes with lazy loading default when state file does not exist", () => {
    const dir = makeTempDir();
    const store = new DesktopStore(path.join(dir, "state.json"));
    const state = store.getState();

    assert.deepEqual(state.servers, []);
    assert.equal(state.lastServerId, null);
    assert.equal(state.settings.keepServersConnected, false);
  });

  it("deduplicates servers by origin and preserves custom labels unless explicitly replaced", () => {
    const dir = makeTempDir();
    const statePath = path.join(dir, "state.json");
    const store = new DesktopStore(statePath);

    const first = store.addOrTouchServer("https://chat.example.com", "Friends", "chat.example.com");
    const touched = store.addOrTouchServer("https://chat.example.com", "", "chat.example.com");

    assert.equal(touched.id, first.id);
    assert.equal(touched.label, "Friends");
    assert.equal(store.getState().servers.length, 1);

    const relabeled = store.addOrTouchServer(
      "https://chat.example.com",
      "Main Chat",
      "chat.example.com",
    );
    assert.equal(relabeled.id, first.id);
    assert.equal(relabeled.label, "Main Chat");

    const reloaded = new DesktopStore(statePath);
    assert.equal(reloaded.getState().servers.length, 1);
    assert.equal(reloaded.getState().servers[0].label, "Main Chat");
    assert.equal(reloaded.getState().lastServerId, first.id);
  });

  it("persists rename, remove, settings, bounds, and server themes atomically", () => {
    const dir = makeTempDir();
    const statePath = path.join(dir, "state.json");
    const store = new DesktopStore(statePath);

    const a = store.addOrTouchServer("http://localhost:8080", undefined, "localhost:8080");
    const b = store.addOrTouchServer("https://chat.example.com", "Work", "chat.example.com");

    store.renameServer(a.id, "Local Dev");
    store.updateSettings({ keepServersConnected: true });
    store.saveWindowBounds({ width: 1280, height: 860, x: 40, y: 20 });

    const customTheme: DesktopTheme = {
      dark: true,
      tokens: {
        bg: "#101418",
        surface: "#161c22",
        raised: "#1e262e",
        fg: "#e6edf3",
        muted: "#8b949e",
        faint: "#586069",
        line: "#30363d",
        accent: "#58a6ff",
        accentFg: "#0d1117",
        danger: "#f85149",
      },
    };
    store.saveServerTheme(a.id, customTheme);

    assert.equal(store.removeServer(b.id), true);

    const reloaded = new DesktopStore(statePath);
    const state = reloaded.getState();

    assert.equal(state.servers.length, 1);
    assert.equal(state.servers[0].label, "Local Dev");
    assert.equal(state.lastServerId, a.id);
    assert.equal(state.settings.keepServersConnected, true);
    assert.deepEqual(state.windowBounds, { width: 1280, height: 860, x: 40, y: 20 });
    assert.deepEqual(state.servers[0].theme, customTheme);
    assert.deepEqual(state.lastTheme, customTheme);
  });

  it("supports IRVC_DESKTOP_CONFIG_DIR override", () => {
    const prev = process.env.IRVC_DESKTOP_CONFIG_DIR;
    try {
      process.env.IRVC_DESKTOP_CONFIG_DIR = "/tmp/irvc-test-override";
      assert.equal(resolveStatePath("/tmp/default"), "/tmp/irvc-test-override/state.json");
      delete process.env.IRVC_DESKTOP_CONFIG_DIR;
      assert.equal(resolveStatePath("/tmp/default"), "/tmp/default/state.json");
    } finally {
      if (prev === undefined) {
        delete process.env.IRVC_DESKTOP_CONFIG_DIR;
      } else {
        process.env.IRVC_DESKTOP_CONFIG_DIR = prev;
      }
    }
  });
});
