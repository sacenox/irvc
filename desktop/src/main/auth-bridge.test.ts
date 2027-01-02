import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  AuthBridge,
  normalizeRequestOrigin,
  type StoredToken,
  type TokenCrypto,
  type WebRequestDetailsLike,
  type WebRequestResponseLike,
} from "./auth-bridge";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "irvc-desktop-auth-"));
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

const mockEncryptedCrypto: TokenCrypto = {
  isEncryptionAvailable: () => true,
  encryptString: (plainText: string) => Buffer.from(`enc:${plainText}`, "utf8"),
  decryptString: (encrypted: Buffer) => {
    const raw = encrypted.toString("utf8");
    if (!raw.startsWith("enc:")) throw new Error("bad ciphertext");
    return raw.slice(4);
  },
};

const mockPlaintextCrypto: TokenCrypto = {
  isEncryptionAvailable: () => false,
  encryptString: () => {
    throw new Error("should not encrypt when unavailable");
  },
  decryptString: () => {
    throw new Error("should not decrypt when unavailable");
  },
};

describe("normalizeRequestOrigin", () => {
  it("normalizes http, https, ws, and wss URLs to matching http(s) origins", () => {
    assert.equal(
      normalizeRequestOrigin("https://chat.example.com/api/v1/me"),
      "https://chat.example.com",
    );
    assert.equal(
      normalizeRequestOrigin("wss://chat.example.com/api/v1/ws"),
      "https://chat.example.com",
    );
    assert.equal(
      normalizeRequestOrigin("wss://chat.example.com:443/api/v1/ws"),
      "https://chat.example.com",
    );
    assert.equal(normalizeRequestOrigin("ws://localhost:8080/api/v1/ws"), "http://localhost:8080");
    assert.equal(
      normalizeRequestOrigin("http://localhost:8080/api/v1/media/pic.png"),
      "http://localhost:8080",
    );
    assert.equal(
      normalizeRequestOrigin("ws://chat.example.com:80/api/v1/ws"),
      "http://chat.example.com",
    );
    assert.equal(normalizeRequestOrigin("ws://[::1]:9000/api/v1/ws"), "http://[::1]:9000");
  });

  it("rejects non-http/ws schemes and malformed URLs", () => {
    assert.equal(normalizeRequestOrigin("irvc-app://app/index.html"), null);
    assert.equal(normalizeRequestOrigin("file:///etc/passwd"), null);
    assert.equal(normalizeRequestOrigin("data:text/plain,hello"), null);
    assert.equal(normalizeRequestOrigin("not a url"), null);
  });
});

describe("AuthBridge", () => {
  it("encrypts tokens when safeStorage is available and writes mode 0600", () => {
    const dir = makeTempDir();
    const tokensPath = path.join(dir, "tokens.json");
    const bridge = new AuthBridge(tokensPath, mockEncryptedCrypto);

    bridge.syncServers([{ id: "s1", origin: "https://chat.example.com" }]);
    bridge.setToken("s1", "https://chat.example.com", "secret-token-1");

    assert.equal(bridge.hasToken("s1"), true);
    assert.equal(bridge.tokenForUrl("https://chat.example.com/api/v1/me"), "secret-token-1");
    assert.equal(bridge.tokenForUrl("wss://chat.example.com/api/v1/ws"), "secret-token-1");

    const stat = fs.statSync(tokensPath);
    assert.equal(stat.mode & 0o777, 0o600);

    const disk = JSON.parse(fs.readFileSync(tokensPath, "utf8")) as Record<string, StoredToken>;
    assert.equal(disk.s1.encrypted, true);
    assert.notEqual(disk.s1.value, "secret-token-1");

    const reloaded = new AuthBridge(tokensPath, mockEncryptedCrypto);
    reloaded.syncServers([{ id: "s1", origin: "https://chat.example.com" }]);
    assert.equal(reloaded.hasToken("s1"), true);
    assert.equal(reloaded.tokenForUrl("https://chat.example.com/api/v1/me"), "secret-token-1");
  });

  it("falls back to plaintext persistence when keyring encryption is unavailable", () => {
    const dir = makeTempDir();
    const tokensPath = path.join(dir, "tokens.json");
    const bridge = new AuthBridge(tokensPath, mockPlaintextCrypto);

    bridge.syncServers([{ id: "s1", origin: "http://localhost:8080" }]);
    bridge.setToken("s1", "http://localhost:8080", "plain-token-1");

    const disk = JSON.parse(fs.readFileSync(tokensPath, "utf8")) as Record<string, StoredToken>;
    assert.deepEqual(disk.s1, { value: "plain-token-1", encrypted: false });

    const reloaded = new AuthBridge(tokensPath, mockPlaintextCrypto);
    reloaded.syncServers([{ id: "s1", origin: "http://localhost:8080" }]);
    assert.equal(reloaded.tokenForUrl("ws://localhost:8080/api/v1/ws"), "plain-token-1");
  });

  it("attaches Authorization header only for registered server origins", () => {
    const dir = makeTempDir();
    const bridge = new AuthBridge(path.join(dir, "tokens.json"), mockEncryptedCrypto);
    bridge.syncServers([
      { id: "s1", origin: "https://alpha.example.com" },
      { id: "s2", origin: "http://localhost:8080" },
    ]);
    bridge.setToken("s1", "https://alpha.example.com", "alpha-tok");
    bridge.setToken("s2", "http://localhost:8080", "local-tok");

    let handler:
      | ((
          details: WebRequestDetailsLike,
          callback: (response: WebRequestResponseLike) => void,
        ) => void)
      | null = null;

    bridge.installWebRequestHook({
      webRequest: {
        onBeforeSendHeaders(listener) {
          handler = listener;
        },
      },
    });

    assert.ok(handler);
    const runHook = (
      url: string,
      requestHeaders: Record<string, string> = {},
    ): WebRequestResponseLike => {
      let result: WebRequestResponseLike = {};
      handler!({ url, requestHeaders }, (res) => {
        result = res;
      });
      return result;
    };

    const alphaRes = runHook("https://alpha.example.com/api/v1/media/photo.png", {
      Accept: "image/*",
    });
    assert.deepEqual(alphaRes.requestHeaders, {
      Accept: "image/*",
      Authorization: "Bearer alpha-tok",
    });

    const avatarImgRes = runHook("https://alpha.example.com/api/media/av_0123456789abcdef.png", {
      Accept: "image/*",
    });
    assert.deepEqual(avatarImgRes.requestHeaders, {
      Accept: "image/*",
      Authorization: "Bearer alpha-tok",
    });

    const avatarUploadRes = runHook("https://alpha.example.com/api/v1/me/avatar", {
      "Content-Type": "multipart/form-data",
    });
    assert.deepEqual(avatarUploadRes.requestHeaders, {
      "Content-Type": "multipart/form-data",
      Authorization: "Bearer alpha-tok",
    });

    const wsRes = runHook("ws://localhost:8080/api/v1/ws", {
      Upgrade: "websocket",
      authorization: "Bearer stale",
    });
    assert.deepEqual(wsRes.requestHeaders, {
      Upgrade: "websocket",
      Authorization: "Bearer local-tok",
    });

    const giphyRes = runHook("https://media.giphy.com/media/abc/giphy.gif", { Accept: "image/*" });
    assert.deepEqual(giphyRes, {});

    const appRes = runHook("irvc-app://app/index.html", { Accept: "text/html" });
    assert.deepEqual(appRes, {});

    bridge.clearToken("s1");
    assert.equal(bridge.hasToken("s1"), false);
    assert.deepEqual(runHook("https://alpha.example.com/api/v1/me"), {});
    assert.equal(
      runHook("http://localhost:8080/api/v1/me").requestHeaders?.Authorization,
      "Bearer local-tok",
    );
  });
});
