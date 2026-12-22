import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  AuthBridge,
  type TokenCrypto,
  type WebRequestDetailsLike,
  type WebRequestResponseLike,
} from "./auth-bridge";
import { applyEmbedReferer, installWebRequestHooks, isAllowedEmbedOrigin } from "./embed";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "irvc-desktop-embed-"));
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

const plainCrypto: TokenCrypto = {
  isEncryptionAvailable: () => false,
  encryptString: () => {
    throw new Error("unused");
  },
  decryptString: () => {
    throw new Error("unused");
  },
};

describe("isAllowedEmbedOrigin", () => {
  it("accepts only canonical allowlisted video embed origins", () => {
    assert.equal(isAllowedEmbedOrigin("https://www.youtube-nocookie.com"), true);
    assert.equal(isAllowedEmbedOrigin("https://player.vimeo.com"), true);
    assert.equal(isAllowedEmbedOrigin("https://geo.dailymotion.com"), true);
    assert.equal(isAllowedEmbedOrigin("https://streamable.com"), true);
    assert.equal(isAllowedEmbedOrigin("https://www.loom.com"), true);
    assert.equal(isAllowedEmbedOrigin("https://fast.wistia.net"), true);

    assert.equal(isAllowedEmbedOrigin("https://evil.example"), false);
    assert.equal(isAllowedEmbedOrigin("http://www.youtube-nocookie.com"), false);
    assert.equal(isAllowedEmbedOrigin("https://www.youtube.com"), false);
    assert.equal(isAllowedEmbedOrigin("irvc-app://app"), false);
  });
});

describe("applyEmbedReferer", () => {
  it("injects HTTPS Referer for allowlisted video embeds when missing or non-HTTP", () => {
    const missing = applyEmbedReferer("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", {
      Accept: "text/html",
    });
    assert.deepEqual(missing, {
      Accept: "text/html",
      Referer: "https://www.youtube-nocookie.com/",
    });

    const customScheme = applyEmbedReferer("https://player.vimeo.com/video/76979871?dnt=1", {
      referer: "irvc-app://app/index.html",
      Accept: "text/html",
    });
    assert.deepEqual(customScheme, {
      Accept: "text/html",
      Referer: "https://player.vimeo.com/",
    });
  });

  it("preserves existing valid HTTP(S) Referer headers", () => {
    const existing = applyEmbedReferer("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", {
      Referer: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    });
    assert.equal(existing, null);
  });

  it("ignores non-embed origins and non-HTTPS URLs", () => {
    assert.equal(applyEmbedReferer("https://example.com/embed/1", {}), null);
    assert.equal(applyEmbedReferer("http://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", {}), null);
    assert.equal(applyEmbedReferer("irvc-app://app/index.html", {}), null);
  });
});

describe("installWebRequestHooks", () => {
  it("applies server auth headers and embed referer headers without leaking tokens", () => {
    const dir = makeTempDir();
    const bridge = new AuthBridge(path.join(dir, "tokens.json"), plainCrypto);
    bridge.syncServers([{ id: "s1", origin: "https://chat.example.com" }]);
    bridge.setToken("s1", "https://chat.example.com", "server-secret");

    let listener:
      | ((
          details: WebRequestDetailsLike,
          callback: (response: WebRequestResponseLike) => void,
        ) => void)
      | null = null;

    installWebRequestHooks(
      {
        webRequest: {
          onBeforeSendHeaders(fn) {
            listener = fn;
          },
        },
      },
      bridge,
    );

    assert.ok(listener);
    const run = (url: string, requestHeaders: Record<string, string> = {}) => {
      let out: WebRequestResponseLike = {};
      listener!({ url, requestHeaders }, (res) => {
        out = res;
      });
      return out;
    };

    assert.deepEqual(run("https://chat.example.com/api/v1/me", { Accept: "application/json" }), {
      requestHeaders: {
        Accept: "application/json",
        Authorization: "Bearer server-secret",
      },
    });

    const embedRes = run("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", {
      Accept: "text/html",
    });
    assert.equal(embedRes.requestHeaders?.Authorization, undefined);
    assert.deepEqual(embedRes, {
      requestHeaders: {
        Accept: "text/html",
        Referer: "https://www.youtube-nocookie.com/",
      },
    });

    assert.deepEqual(run("https://example.org/other", { Accept: "*/*" }), {});
  });
});
