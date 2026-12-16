const FETCH_TIMEOUT_MS = 5000;
const MAX_HTML_BYTES = 256 * 1024;
const MAX_DATA_URI_BYTES = 256 * 1024;
const MAX_ICON_BYTES = 512 * 1024;

const ALLOWED_IMAGE_MIMES = new Set([
  "image/svg+xml",
  "image/png",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/webp",
  "image/jpeg",
  "image/gif",
]);

const REJECTED_CONTENT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "application/json",
  "text/plain",
  "text/css",
  "text/javascript",
  "application/javascript",
]);

const FALLBACK_PATHS = ["/favicon.svg", "/favicon.png", "/favicon.ico"] as const;

const ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&lt;": "<",
  "&gt;": ">",
};

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(?:amp|quot|#39|apos|lt|gt);/gi, (match) => {
    return ENTITY_MAP[match.toLowerCase()] ?? match;
  });
}

function normalizeHttpOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function stripMimeParams(contentType: string | null): string {
  if (!contentType) return "";
  return contentType.split(";", 1)[0].trim().toLowerCase();
}

function isAsciiWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isTagNameBoundary(ch: string | undefined): boolean {
  return ch === undefined || isAsciiWhitespace(ch) || ch === "/" || ch === ">";
}

function parseLinkTags(html: string): Array<Map<string, string>> {
  const tags: Array<Map<string, string>> = [];
  const lower = html.toLowerCase();
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;

    if (lower.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (lower.startsWith("<script", lt) && isTagNameBoundary(html[lt + 7])) {
      const end = lower.indexOf("</script", lt + 7);
      if (end === -1) break;
      const closeGt = html.indexOf(">", end + 8);
      i = closeGt === -1 ? len : closeGt + 1;
      continue;
    }

    if (lower.startsWith("<style", lt) && isTagNameBoundary(html[lt + 6])) {
      const end = lower.indexOf("</style", lt + 6);
      if (end === -1) break;
      const closeGt = html.indexOf(">", end + 7);
      i = closeGt === -1 ? len : closeGt + 1;
      continue;
    }

    if (!lower.startsWith("<link", lt) || !isTagNameBoundary(html[lt + 5])) {
      i = lt + 1;
      continue;
    }

    let pos = lt + 5;
    const attrs = new Map<string, string>();

    while (pos < len) {
      while (pos < len && (isAsciiWhitespace(html[pos]) || html[pos] === "/")) {
        pos += 1;
      }
      if (pos >= len) break;
      if (html[pos] === ">") {
        pos += 1;
        break;
      }

      const nameStart = pos;
      while (
        pos < len &&
        !isAsciiWhitespace(html[pos]) &&
        html[pos] !== "=" &&
        html[pos] !== ">" &&
        html[pos] !== "/"
      ) {
        pos += 1;
      }
      const attrName = html.slice(nameStart, pos).toLowerCase();

      while (pos < len && isAsciiWhitespace(html[pos])) {
        pos += 1;
      }

      let attrValue = "";
      if (pos < len && html[pos] === "=") {
        pos += 1;
        while (pos < len && isAsciiWhitespace(html[pos])) {
          pos += 1;
        }
        if (pos < len && (html[pos] === '"' || html[pos] === "'")) {
          const quote = html[pos];
          pos += 1;
          const valStart = pos;
          const valEnd = html.indexOf(quote, pos);
          if (valEnd === -1) {
            attrValue = html.slice(valStart);
            pos = len;
          } else {
            attrValue = html.slice(valStart, valEnd);
            pos = valEnd + 1;
          }
        } else {
          const valStart = pos;
          while (pos < len && !isAsciiWhitespace(html[pos]) && html[pos] !== ">") {
            pos += 1;
          }
          attrValue = html.slice(valStart, pos);
        }
      }

      if (attrName && !attrs.has(attrName)) {
        attrs.set(attrName, decodeHtmlEntities(attrValue));
      }
    }

    tags.push(attrs);
    i = pos;
  }

  return tags;
}

function normalizeDataUri(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^data:/i.test(trimmed)) return null;
  if (Buffer.byteLength(trimmed, "utf8") > MAX_DATA_URI_BYTES) return null;

  const commaIdx = trimmed.indexOf(",");
  if (commaIdx === -1) return null;

  const meta = trimmed.slice(5, commaIdx);
  const payload = trimmed.slice(commaIdx + 1);
  if (!payload.trim()) return null;

  const parts = meta.split(";").map((part) => part.trim());
  const mime = (parts[0] ?? "").toLowerCase();
  if (!ALLOWED_IMAGE_MIMES.has(mime)) return null;

  const isBase64 = parts.slice(1).some((part) => part.toLowerCase() === "base64");
  const normalizedPayload =
    mime === "image/svg+xml" && !isBase64 ? payload.replaceAll("#", "%23") : payload;
  const normalized = `data:${meta},${normalizedPayload}`;

  if (Buffer.byteLength(normalized, "utf8") > MAX_DATA_URI_BYTES) return null;
  return normalized;
}

function formatRank(href: string, typeAttr: string | undefined): number {
  const declared = stripMimeParams(typeAttr ?? null);
  if (declared === "image/svg+xml") return 0;
  if (declared === "image/png") return 1;
  if (declared === "image/webp") return 2;

  if (/^data:/i.test(href)) {
    const commaIdx = href.indexOf(",");
    const mime = stripMimeParams(commaIdx === -1 ? "" : href.slice(5, commaIdx));
    if (mime === "image/svg+xml") return 0;
    if (mime === "image/png") return 1;
    if (mime === "image/webp") return 2;
    return 3;
  }

  try {
    const pathname = new URL(href).pathname.toLowerCase();
    if (pathname.endsWith(".svg")) return 0;
    if (pathname.endsWith(".png")) return 1;
    if (pathname.endsWith(".webp")) return 2;
  } catch {
    return 3;
  }
  return 3;
}

export function extractIconCandidates(html: string, origin: string): string[] {
  const baseOrigin = normalizeHttpOrigin(origin);
  const links = parseLinkTags(html);
  const candidates: Array<{ href: string; relRank: number; fmtRank: number; index: number }> = [];

  for (let idx = 0; idx < links.length; idx += 1) {
    const attrs = links[idx];
    const rel = attrs.get("rel") ?? "";
    const tokens = rel.toLowerCase().trim().split(/\s+/).filter(Boolean);

    let relRank = -1;
    if (tokens.includes("icon")) {
      relRank = 0;
    } else if (tokens.includes("apple-touch-icon")) {
      relRank = 1;
    }
    if (relRank === -1) continue;

    const rawHref = (attrs.get("href") ?? "").trim();
    if (!rawHref) continue;

    let resolved: string | null = null;
    if (/^data:/i.test(rawHref)) {
      resolved = normalizeDataUri(rawHref);
    } else if (baseOrigin) {
      try {
        const parsed = new URL(rawHref, `${baseOrigin}/`);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          resolved = parsed.href;
        }
      } catch {
        resolved = null;
      }
    }

    if (!resolved) continue;
    candidates.push({
      href: resolved,
      relRank,
      fmtRank: formatRank(resolved, attrs.get("type")),
      index: idx,
    });
  }

  candidates.sort((a, b) => {
    if (a.relRank !== b.relRank) return a.relRank - b.relRank;
    if (a.fmtRank !== b.fmtRank) return a.fmtRank - b.fmtRank;
    return a.index - b.index;
  });

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of candidates) {
    if (!seen.has(item.href)) {
      seen.add(item.href);
      result.push(item.href);
    }
  }
  return result;
}

function sniffSvg(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 512))).toString("utf8");
  let text = head.replace(/^\uFEFF/, "").trimStart();

  while (text.length > 0) {
    if (text.startsWith("<?")) {
      const end = text.indexOf("?>");
      if (end === -1) return false;
      text = text.slice(end + 2).trimStart();
      continue;
    }
    if (text.startsWith("<!--")) {
      const end = text.indexOf("-->");
      if (end === -1) return false;
      text = text.slice(end + 3).trimStart();
      continue;
    }
    if (/^<!doctype\s/i.test(text)) {
      const end = text.indexOf(">");
      if (end === -1) return false;
      text = text.slice(end + 1).trimStart();
      continue;
    }
    break;
  }

  return /^<svg(?:[\s/>]|$)/i.test(text);
}

function sniffImageMime(bytes: Uint8Array): string | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x01 &&
    bytes[3] === 0x00
  ) {
    return "image/x-icon";
  }

  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }

  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  if (sniffSvg(bytes)) {
    return "image/svg+xml";
  }

  return null;
}

async function readResponseBytes(
  res: Response,
  maxBytes: number,
  rejectOnOverflow: boolean,
): Promise<Uint8Array | null> {
  const contentLengthHeader = res.headers.get("content-length");
  if (rejectOnOverflow && contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
  }

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return rejectOnOverflow ? null : buf.subarray(0, maxBytes);
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (total + value.byteLength > maxBytes) {
        if (rejectOnOverflow) {
          await reader.cancel().catch(() => {});
          return null;
        }
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        await reader.cancel().catch(() => {});
        break;
      }

      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function fetchIconAsDataUri(url: string, fetcher: typeof fetch): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetcher(url, {
      method: "GET",
      credentials: "omit",
      signal: controller.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }

    const rawType = stripMimeParams(res.headers.get("content-type"));
    if (REJECTED_CONTENT_TYPES.has(rawType)) {
      await res.body?.cancel().catch(() => {});
      return null;
    }

    const bytes = await readResponseBytes(res, MAX_ICON_BYTES, true);
    if (!bytes || bytes.byteLength === 0) return null;

    let mime: string | null = null;
    if (ALLOWED_IMAGE_MIMES.has(rawType)) {
      mime = rawType;
    } else if (
      rawType === "" ||
      rawType === "application/octet-stream" ||
      rawType === "binary/octet-stream" ||
      rawType === "application/xml" ||
      rawType === "text/xml" ||
      rawType.startsWith("image/")
    ) {
      mime = sniffImageMime(bytes);
    }

    if (!mime) return null;
    return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHomeHtml(origin: string, fetcher: typeof fetch): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetcher(`${origin}/`, {
      method: "GET",
      credentials: "omit",
      signal: controller.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }

    const rawType = stripMimeParams(res.headers.get("content-type"));
    if (rawType !== "text/html" && rawType !== "application/xhtml+xml") {
      await res.body?.cancel().catch(() => {});
      return null;
    }

    const bytes = await readResponseBytes(res, MAX_HTML_BYTES, false);
    if (!bytes || bytes.byteLength === 0) return null;
    return Buffer.from(bytes).toString("utf8");
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveServerFavicon(
  origin: string,
  fetchImpl?: typeof fetch,
): Promise<string | null> {
  const baseOrigin = normalizeHttpOrigin(origin);
  if (!baseOrigin) return null;

  const fetcher = fetchImpl ?? fetch;
  const triedUrls = new Set<string>();

  const html = await fetchHomeHtml(baseOrigin, fetcher);
  if (html) {
    const candidates = extractIconCandidates(html, baseOrigin);
    for (const candidate of candidates) {
      if (/^data:/i.test(candidate)) {
        return candidate;
      }
      if (triedUrls.has(candidate)) continue;
      triedUrls.add(candidate);
      const dataUri = await fetchIconAsDataUri(candidate, fetcher);
      if (dataUri) return dataUri;
    }
  }

  for (const fallbackPath of FALLBACK_PATHS) {
    const fallbackUrl = `${baseOrigin}${fallbackPath}`;
    if (triedUrls.has(fallbackUrl)) continue;
    triedUrls.add(fallbackUrl);
    const dataUri = await fetchIconAsDataUri(fallbackUrl, fetcher);
    if (dataUri) return dataUri;
  }

  return null;
}

export class FaviconCache {
  private readonly cache = new Map<string, string | null>();
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private readonly fetchImpl?: typeof fetch;

  constructor(fetchImpl?: typeof fetch) {
    this.fetchImpl = fetchImpl;
  }

  async get(origin: string, force = false): Promise<string | null> {
    const key = normalizeHttpOrigin(origin) ?? origin;
    if (!force) {
      if (this.cache.has(key)) {
        return this.cache.get(key) ?? null;
      }
      const existing = this.inFlight.get(key);
      if (existing) {
        return existing;
      }
    }

    const pending = resolveServerFavicon(key, this.fetchImpl).then((result) => {
      if (this.inFlight.get(key) === pending) {
        this.inFlight.delete(key);
        this.cache.set(key, result);
      }
      return result;
    });

    this.inFlight.set(key, pending);
    return pending;
  }

  delete(origin: string): void {
    const key = normalizeHttpOrigin(origin) ?? origin;
    this.cache.delete(key);
    this.inFlight.delete(key);
  }
}
