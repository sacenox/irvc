import type { AuthBridge, WebRequestSessionLike } from "./auth-bridge";

export const ALLOWED_EMBED_ORIGINS = new Set([
  "https://www.youtube-nocookie.com",
  "https://player.vimeo.com",
  "https://geo.dailymotion.com",
  "https://streamable.com",
  "https://www.loom.com",
  "https://fast.wistia.net",
]);

const EMBED_REFERER_ORIGINS = new Set([...ALLOWED_EMBED_ORIGINS, "https://www.youtube.com"]);

export function isAllowedEmbedOrigin(origin: string): boolean {
  return ALLOWED_EMBED_ORIGINS.has(origin);
}

function hasHttpReferer(requestHeaders: Record<string, string>): boolean {
  for (const [key, value] of Object.entries(requestHeaders)) {
    if (key.toLowerCase() !== "referer") continue;
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }
  return false;
}

export function applyEmbedReferer(
  url: string,
  requestHeaders: Record<string, string>,
): Record<string, string> | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" || parsed.port || !EMBED_REFERER_ORIGINS.has(parsed.origin)) {
    return null;
  }

  if (hasHttpReferer(requestHeaders)) {
    return null;
  }

  const nextHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(requestHeaders)) {
    if (key.toLowerCase() !== "referer") {
      nextHeaders[key] = value;
    }
  }
  nextHeaders.Referer = `${parsed.origin}/`;
  return nextHeaders;
}

export function installWebRequestHooks(
  ses: WebRequestSessionLike,
  authBridge: Pick<AuthBridge, "applyRequestHeaders">,
): void {
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    let headers = details.requestHeaders;
    let changed = false;

    const withAuth = authBridge.applyRequestHeaders(details.url, headers);
    if (withAuth) {
      headers = withAuth;
      changed = true;
    }

    const withReferer = applyEmbedReferer(details.url, headers);
    if (withReferer) {
      headers = withReferer;
      changed = true;
    }

    callback(changed ? { requestHeaders: headers } : {});
  });
}
