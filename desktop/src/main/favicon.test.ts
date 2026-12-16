import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FaviconCache, extractIconCandidates, resolveServerFavicon } from "./favicon";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const ICO_BYTES = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

const STOCK_IRVC_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <script>
      var fake = '<link rel="icon" href="/should-be-ignored.png" />';
    </script>
    <link
      rel="icon"
      href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' fill='%230a0806'/><circle cx='16' cy='16' r='5' fill='%23ffcc55'/></svg>"
    />
    <title>irvc</title>
  </head>
  <body></body>
</html>`;

describe("extractIconCandidates", () => {
  it("extracts stock IRVC multiline inline SVG data URI", () => {
    const candidates = extractIconCandidates(STOCK_IRVC_HTML, "https://chat.example.com");
    assert.deepEqual(candidates, [
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' fill='%230a0806'/><circle cx='16' cy='16' r='5' fill='%23ffcc55'/></svg>",
    ]);
  });

  it("encodes literal hash characters in non-base64 SVG data URIs", () => {
    const html = `<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><rect fill='#ff00aa'/></svg>">`;
    const candidates = extractIconCandidates(html, "https://chat.example.com");
    assert.deepEqual(candidates, [
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><rect fill='%23ff00aa'/></svg>",
    ]);
  });

  it("prioritizes standard icon over apple-touch-icon and prefers svg > png > webp > other", () => {
    const html = `
      <link rel="stylesheet" href="/app.css" />
      <link rel="manifest" href="/manifest.json" />
      <link rel="mask-icon" href="/safari-pinned.svg" color="#000000" />
      <link rel="apple-touch-icon" href="/apple.svg" />
      <link href=/favicon.ico rel="shortcut icon">
      <link href='/icons/logo.webp' rel='icon'>
      <link rel="icon" type="image/png" href="/icons/logo.png?v=1&amp;size=32" />
      <link href="/icons/logo.svg" rel="icon" />
    `;
    const candidates = extractIconCandidates(html, "https://chat.example.com");
    assert.deepEqual(candidates, [
      "https://chat.example.com/icons/logo.svg",
      "https://chat.example.com/icons/logo.png?v=1&size=32",
      "https://chat.example.com/icons/logo.webp",
      "https://chat.example.com/favicon.ico",
      "https://chat.example.com/apple.svg",
    ]);
  });

  it("decodes HTML entities and rejects dangerous schemes and disallowed data URIs", () => {
    const html = `
      <link rel="icon" href="javascript:alert(1)" />
      <link rel="icon" href="file:///etc/passwd" />
      <link rel="icon" href="data:text/html,<script>alert(1)</script>" />
      <link rel="icon" href="data:image/svg+xml,&lt;svg xmlns=&quot;http://www.w3.org/2000/svg&quot;&gt;&lt;title&gt;a&#39;b&lt;/title&gt;&lt;/svg&gt;" />
    `;
    const candidates = extractIconCandidates(html, "https://chat.example.com");
    assert.deepEqual(candidates, [
      'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><title>a\'b</title></svg>',
    ]);
  });

  it("rejects oversized data URIs above 256 KB", () => {
    const huge = "a".repeat(257 * 1024);
    const html = `<link rel="icon" href="data:image/png;base64,${huge}" />`;
    const candidates = extractIconCandidates(html, "https://chat.example.com");
    assert.deepEqual(candidates, []);
  });
});

describe("resolveServerFavicon", () => {
  it("resolves stock IRVC inline SVG data URI without extra fetches", async () => {
    const seen: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      seen.push(url);
      assert.equal(init?.credentials, "omit");
      if (url === "https://chat.example.com/") {
        return new Response(STOCK_IRVC_HTML, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await resolveServerFavicon("https://chat.example.com", mockFetch);
    assert.equal(
      result,
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' fill='%230a0806'/><circle cx='16' cy='16' r='5' fill='%23ffcc55'/></svg>",
    );
    assert.deepEqual(seen, ["https://chat.example.com/"]);
  });

  it("resolves external icon link to a base64 data URI", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://chat.example.com/") {
        return new Response('<head><link rel="icon" href="/assets/icon.png"></head>', {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url === "https://chat.example.com/assets/icon.png") {
        return new Response(PNG_BYTES, {
          status: 200,
          headers: { "content-type": "image/png; charset=binary" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await resolveServerFavicon("https://chat.example.com", mockFetch);
    assert.equal(result, `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`);
  });

  it("probes fallback paths in order when HTML has no icon link", async () => {
    const seen: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      seen.push(url);
      if (url === "https://chat.example.com/") {
        return new Response("<html><head><title>hi</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url === "https://chat.example.com/favicon.ico") {
        return new Response(ICO_BYTES, {
          status: 200,
          headers: { "content-type": "image/x-icon" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await resolveServerFavicon("https://chat.example.com", mockFetch);
    assert.equal(result, `data:image/x-icon;base64,${Buffer.from(ICO_BYTES).toString("base64")}`);
    assert.deepEqual(seen, [
      "https://chat.example.com/",
      "https://chat.example.com/favicon.svg",
      "https://chat.example.com/favicon.png",
      "https://chat.example.com/favicon.ico",
    ]);
  });

  it("rejects SPA text/html, application/json, text/plain, and empty 200 responses on fallback icons", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://spa.example.com/") {
        return new Response("<html><head></head><body>SPA</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url === "https://spa.example.com/favicon.svg") {
        return new Response("<html><body><svg></svg></body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url === "https://spa.example.com/favicon.png") {
        return new Response('{"error":"none"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://spa.example.com/favicon.ico") {
        return new Response("not an icon", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      return new Response(null, { status: 404 });
    };

    const result = await resolveServerFavicon("https://spa.example.com", mockFetch);
    assert.equal(result, null);
  });

  it("sniffs magic bytes for icons served as application/octet-stream", async () => {
    const cases: Array<{ path: string; bytes: Uint8Array; expectedMime: string }> = [
      { path: "/icon.ico", bytes: ICO_BYTES, expectedMime: "image/x-icon" },
      { path: "/icon.png", bytes: PNG_BYTES, expectedMime: "image/png" },
      { path: "/icon.gif", bytes: GIF_BYTES, expectedMime: "image/gif" },
      { path: "/icon.jpg", bytes: JPEG_BYTES, expectedMime: "image/jpeg" },
      { path: "/icon.webp", bytes: WEBP_BYTES, expectedMime: "image/webp" },
      {
        path: "/icon.svg",
        bytes: new TextEncoder().encode(
          '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>',
        ),
        expectedMime: "image/svg+xml",
      },
    ];

    for (const tc of cases) {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://sniff.example.com/") {
          return new Response(`<link rel="icon" href="${tc.path}">`, {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        }
        if (url === `https://sniff.example.com${tc.path}`) {
          return new Response(new Uint8Array(tc.bytes), {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
          });
        }
        return new Response("not found", { status: 404 });
      };

      const result = await resolveServerFavicon("https://sniff.example.com", mockFetch);
      assert.equal(
        result,
        `data:${tc.expectedMime};base64,${Buffer.from(tc.bytes).toString("base64")}`,
      );
    }
  });

  it("enforces icon byte size limit and handles network errors and invalid origins", async () => {
    const oversized = new Uint8Array(513 * 1024);
    oversized.set(PNG_BYTES, 0);

    const sizeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://big.example.com/") {
        return new Response('<link rel="icon" href="/huge.png">', {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url === "https://big.example.com/huge.png") {
        return new Response(oversized, {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("", { status: 404 });
    };

    assert.equal(await resolveServerFavicon("https://big.example.com", sizeFetch), null);

    const failingFetch: typeof fetch = async () => {
      throw new Error("network down");
    };
    assert.equal(await resolveServerFavicon("https://down.example.com", failingFetch), null);
    assert.equal(await resolveServerFavicon("file:///etc/passwd", failingFetch), null);
    assert.equal(await resolveServerFavicon("not a url", failingFetch), null);
  });
});

describe("FaviconCache", () => {
  it("caches results, deduplicates concurrent requests, supports force refresh and delete", async () => {
    let calls = 0;
    let version = 1;
    let releaseFirst = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://cache.example.com/") {
        calls += 1;
        if (calls === 1) {
          await firstGate;
        }
        return new Response(
          `<link rel="icon" href="data:image/svg+xml,<svg data-v='${version}'/>">`,
          {
            status: 200,
            headers: { "content-type": "text/html" },
          },
        );
      }
      return new Response("", { status: 404 });
    };

    const cache = new FaviconCache(mockFetch);

    const p1 = cache.get("https://cache.example.com");
    const p2 = cache.get("https://cache.example.com");
    assert.equal(calls, 1);
    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, "data:image/svg+xml,<svg data-v='1'/>");
    assert.equal(r2, r1);

    const cached = await cache.get("https://cache.example.com");
    assert.equal(cached, r1);
    assert.equal(calls, 1);

    version = 2;
    const forced = await cache.get("https://cache.example.com", true);
    assert.equal(forced, "data:image/svg+xml,<svg data-v='2'/>");
    assert.equal(calls, 2);

    version = 3;
    cache.delete("https://cache.example.com");
    const afterDelete = await cache.get("https://cache.example.com");
    assert.equal(afterDelete, "data:image/svg+xml,<svg data-v='3'/>");
    assert.equal(calls, 3);
  });
});
