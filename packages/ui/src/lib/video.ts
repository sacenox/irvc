import type { PreviewVideo } from "./types";

export type PlayableVideo =
  | {
      kind: "embed";
      embedUrl: string;
      playUrl: string;
      host: string;
      aspectRatio: number;
    }
  | {
      kind: "stream";
      streamUrl: string;
      mimeType: string;
      host: string;
      aspectRatio: number;
    };

const YOUTUBE_EMBED_PATH = /^\/embed\/[A-Za-z0-9_-]{11}$/;
const VIMEO_EMBED_PATH = /^\/video\/[0-9]{1,16}$/;
const DAILYMOTION_ID = /^[A-Za-z0-9]{4,32}$/;
const STREAMABLE_EMBED_PATH = /^\/e\/[A-Za-z0-9]{4,16}$/;
const LOOM_EMBED_PATH = /^\/embed\/[0-9a-fA-F]{16,64}$/;
const WISTIA_EMBED_PATH = /^\/embed\/iframe\/[A-Za-z0-9]{6,32}$/;

const DEFAULT_ASPECT_RATIO = 16 / 9;
const MIN_ASPECT_RATIO = 4 / 3;
const MAX_ASPECT_RATIO = 21 / 9;

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
}

export function videoAspectRatio(video?: PreviewVideo): number {
  if (!video?.width || !video?.height || video.width <= 0 || video.height <= 0) {
    return DEFAULT_ASPECT_RATIO;
  }
  const ratio = video.width / video.height;
  if (!Number.isFinite(ratio) || ratio <= 0) return DEFAULT_ASPECT_RATIO;
  return Math.min(MAX_ASPECT_RATIO, Math.max(MIN_ASPECT_RATIO, ratio));
}

function validateEmbedUrl(raw: string): URL | null {
  const parsed = parseUrl(raw);
  if (
    !parsed ||
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.port
  ) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  switch (host) {
    case "www.youtube-nocookie.com":
      return YOUTUBE_EMBED_PATH.test(parsed.pathname) ? parsed : null;
    case "player.vimeo.com":
      return VIMEO_EMBED_PATH.test(parsed.pathname) ? parsed : null;
    case "geo.dailymotion.com":
      return parsed.pathname === "/player.html" &&
        DAILYMOTION_ID.test(parsed.searchParams.get("video") ?? "")
        ? parsed
        : null;
    case "streamable.com":
      return STREAMABLE_EMBED_PATH.test(parsed.pathname) ? parsed : null;
    case "www.loom.com":
      return LOOM_EMBED_PATH.test(parsed.pathname) ? parsed : null;
    case "fast.wistia.net":
      return WISTIA_EMBED_PATH.test(parsed.pathname) ? parsed : null;
    default:
      return null;
  }
}

function embedPlayUrl(parsed: URL): string {
  const next = new URL(parsed.toString());
  next.searchParams.set("autoplay", "1");
  if (next.hostname.toLowerCase() === "www.youtube-nocookie.com") {
    next.searchParams.set("rel", "0");
  }
  return next.toString();
}

function validateStream(
  raw: string,
  type?: string,
): { url: string; mimeType: string; host: string } | null {
  const parsed = parseUrl(raw);
  if (!parsed || parsed.username || parsed.password || !parsed.hostname) {
    return null;
  }
  const isHttps = parsed.protocol === "https:";
  const isLocalHttp = parsed.protocol === "http:" && isLocalHost(parsed.hostname);
  if (!isHttps && !isLocalHttp) {
    return null;
  }
  const lowerType = (type ?? "").toLowerCase();
  let mimeType = "";
  if (lowerType === "video/mp4" || lowerType === "video/webm") {
    mimeType = lowerType;
  } else if (!lowerType) {
    const lowerPath = parsed.pathname.toLowerCase();
    if (lowerPath.endsWith(".mp4")) mimeType = "video/mp4";
    else if (lowerPath.endsWith(".webm")) mimeType = "video/webm";
  }
  if (!mimeType) return null;
  return {
    url: parsed.toString(),
    mimeType,
    host: parsed.hostname.replace(/^www\./, ""),
  };
}

export function resolvePlayableVideo(video?: PreviewVideo): PlayableVideo | null {
  if (!video?.url) return null;
  const aspectRatio = videoAspectRatio(video);

  if (video.kind === "embed") {
    const parsed = validateEmbedUrl(video.url);
    if (!parsed) return null;
    return {
      kind: "embed",
      embedUrl: parsed.toString(),
      playUrl: embedPlayUrl(parsed),
      host: parsed.hostname.replace(/^www\./, ""),
      aspectRatio,
    };
  }

  if (video.kind === "stream") {
    const stream = validateStream(video.url, video.type);
    if (!stream) return null;
    return {
      kind: "stream",
      streamUrl: stream.url,
      mimeType: stream.mimeType,
      host: stream.host,
      aspectRatio,
    };
  }

  return null;
}
