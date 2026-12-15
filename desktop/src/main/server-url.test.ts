import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseServerInput, serverMonogram } from "./server-url";

describe("parseServerInput", () => {
  it("normalizes bare hostnames to https", () => {
    const result = parseServerInput("chat.example.com");
    assert.deepEqual(result, {
      ok: true,
      origin: "https://chat.example.com",
      targetUrl: "https://chat.example.com/",
      defaultLabel: "chat.example.com",
      inviteToken: null,
    });
  });

  it("normalizes loopback addresses without scheme to http", () => {
    assert.deepEqual(parseServerInput("localhost:8080"), {
      ok: true,
      origin: "http://localhost:8080",
      targetUrl: "http://localhost:8080/",
      defaultLabel: "localhost:8080",
      inviteToken: null,
    });

    assert.deepEqual(parseServerInput("127.0.0.1:8080/join?token=abc"), {
      ok: true,
      origin: "http://127.0.0.1:8080",
      targetUrl: "http://127.0.0.1:8080/join?token=abc",
      defaultLabel: "127.0.0.1:8080",
      inviteToken: "abc",
    });

    assert.deepEqual(parseServerInput("[::1]:9000"), {
      ok: true,
      origin: "http://[::1]:9000",
      targetUrl: "http://[::1]:9000/",
      defaultLabel: "[::1]:9000",
      inviteToken: null,
    });
  });

  it("extracts inviteToken only for /join URLs with a non-empty token", () => {
    const invite = parseServerInput("  https://chat.example.com:8443/join?token=secret123  ");
    assert.deepEqual(invite, {
      ok: true,
      origin: "https://chat.example.com:8443",
      targetUrl: "https://chat.example.com:8443/join?token=secret123",
      defaultLabel: "chat.example.com:8443",
      inviteToken: "secret123",
    });

    const missing = parseServerInput("https://chat.example.com/join");
    assert.equal(missing.ok, true);
    if (missing.ok) assert.equal(missing.inviteToken, null);

    const blank = parseServerInput("https://chat.example.com/join?token=%20%20");
    assert.equal(blank.ok, true);
    if (blank.ok) assert.equal(blank.inviteToken, null);

    const wrongPath = parseServerInput("https://chat.example.com/other?token=secret123");
    assert.equal(wrongPath.ok, true);
    if (wrongPath.ok) assert.equal(wrongPath.inviteToken, null);
  });

  it("rejects empty input, unsupported schemes, and embedded credentials", () => {
    assert.equal(parseServerInput("   ").ok, false);
    assert.equal(parseServerInput("file:///etc/passwd").ok, false);
    assert.equal(parseServerInput("javascript:alert(1)").ok, false);
    assert.equal(parseServerInput("ftp://files.example.com").ok, false);
    assert.equal(parseServerInput("https://user:pass@chat.example.com").ok, false);
    assert.equal(parseServerInput("https://user@chat.example.com").ok, false);
    assert.equal(parseServerInput("https://").ok, false);
  });
});

describe("serverMonogram", () => {
  it("builds 1 to 2 character uppercase monograms", () => {
    assert.equal(serverMonogram("chat.example.com"), "CH");
    assert.equal(serverMonogram("my server"), "MS");
    assert.equal(serverMonogram("localhost:8080"), "LO");
    assert.equal(serverMonogram("home-chat"), "HC");
    assert.equal(serverMonogram("a.io"), "A");
    assert.equal(serverMonogram("  "), "?");
  });
});
