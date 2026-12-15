import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultTheme, parseSyncedTheme, themesEqual, toWindowBackgroundColor } from "./theme";

describe("theme", () => {
  it("parses valid IRVC theme snapshots", () => {
    const sample = defaultTheme(true);
    const parsed = parseSyncedTheme(sample);
    assert.deepEqual(parsed, sample);
    assert.equal(themesEqual(sample, parsed!), true);
  });

  it("rejects incomplete or unsafe theme payloads", () => {
    assert.equal(parseSyncedTheme(null), null);
    assert.equal(parseSyncedTheme({ dark: true, tokens: { bg: "#000" } }), null);

    const unsafe = defaultTheme(false);
    unsafe.tokens.bg = "#fff; background: url(javascript:alert(1))";
    assert.equal(parseSyncedTheme(unsafe), null);
  });

  it("converts rgb and hex values cleanly for native window background", () => {
    assert.equal(toWindowBackgroundColor("#123456", true), "#123456");
    assert.equal(toWindowBackgroundColor("rgb(16, 32, 48)", true), "#102030");
    assert.equal(toWindowBackgroundColor("not-a-color", true), "#0b0906");
    assert.equal(toWindowBackgroundColor("not-a-color", false), "#f6efe2");
  });
});
