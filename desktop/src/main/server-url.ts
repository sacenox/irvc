export type ParseServerResult =
  | {
      ok: true;
      origin: string;
      targetUrl: string;
      defaultLabel: string;
      inviteToken: string | null;
    }
  | { ok: false; error: string };

const NON_PORT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:$|[/?#]))/;

function isLoopbackAuthority(authority: string): boolean {
  const lower = authority.toLowerCase();
  if (lower === "[::1]" || lower.startsWith("[::1]:")) {
    return true;
  }
  const host = lower.split(":")[0];
  return host === "localhost" || host === "127.0.0.1";
}

export function parseServerInput(raw: string): ParseServerResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a server URL or hostname." };
  }

  let candidate = trimmed;
  if (!trimmed.includes("://")) {
    if (NON_PORT_SCHEME_RE.test(trimmed)) {
      return { ok: false, error: "Only http:// and https:// server URLs are supported." };
    }
    const authority = trimmed.split(/[/?#]/, 1)[0] ?? "";
    const scheme = isLoopbackAuthority(authority) ? "http://" : "https://";
    candidate = scheme + trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: "Invalid server URL. Enter a hostname or http(s) URL." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http:// and https:// server URLs are supported." };
  }

  if (!parsed.hostname || parsed.origin === "null") {
    return { ok: false, error: "Server URL is missing a hostname." };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "Server URLs with embedded credentials are not allowed." };
  }

  let inviteToken: string | null = null;
  if (parsed.pathname === "/join") {
    const rawToken = parsed.searchParams.get("token")?.trim();
    if (rawToken) {
      inviteToken = rawToken;
    }
  }

  return {
    ok: true,
    origin: parsed.origin,
    targetUrl: parsed.href,
    defaultLabel: parsed.host,
    inviteToken,
  };
}

export function serverMonogram(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) {
    return "?";
  }

  const words = trimmed
    .split(/\s+/)
    .map((part) => part.replace(/^[^a-zA-Z0-9]+/, ""))
    .filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  const cleaned = trimmed.replace(/^\[/, "");
  const primary = cleaned.split(/[.:]/, 1)[0] ?? cleaned;
  const hyphenParts = primary
    .split(/[-_]+/)
    .map((part) => part.replace(/^[^a-zA-Z0-9]+/, ""))
    .filter(Boolean);
  if (hyphenParts.length >= 2) {
    return (hyphenParts[0][0] + hyphenParts[1][0]).toUpperCase();
  }

  const chars = primary.replace(/[^a-zA-Z0-9]/g, "");
  if (!chars) {
    return trimmed.slice(0, 2).toUpperCase();
  }
  return chars.slice(0, 2).toUpperCase();
}
