import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Play, X } from "lucide-react";
import { userColor } from "../lib/scheme";
import { useServer } from "../lib/server";
import type { Preview } from "../lib/types";
import { resolvePlayableVideo } from "../lib/video";

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

export default function LinkPreview({
  preview,
  collapsed,
  onToggle,
  className = "pl-5 md:pl-8",
}: {
  preview: Preview;
  collapsed: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const server = useServer();
  const site = preview.site || host(preview.url);
  const playable = resolvePlayableVideo(preview.video);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (collapsed) setPlaying(false);
  }, [collapsed]);

  useEffect(() => {
    setPlaying(false);
  }, [preview.url, preview.video?.url]);

  return (
    <div className={className}>
      <div className="flex max-w-md items-center gap-2">
        <button
          type="button"
          onClick={onToggle}
          title={collapsed ? "show preview" : "hide preview"}
          className="flex min-w-0 items-center gap-1 text-xs leading-6 text-faint hover:text-muted"
        >
          {collapsed ? (
            <ChevronRight className="size-3 shrink-0" />
          ) : (
            <ChevronDown className="size-3 shrink-0" />
          )}
          <span className="truncate">preview{collapsed && ` · ${site}`}</span>
        </button>
        {!collapsed && playable && playing && (
          <button
            type="button"
            onClick={() => setPlaying(false)}
            className="inline-flex shrink-0 items-center gap-1 text-xs leading-6 text-faint hover:text-fg"
          >
            <X className="size-3 shrink-0" />
            <span>close player</span>
          </button>
        )}
      </div>
      {!collapsed && (
        <div className="mt-0.5 mb-1 flex items-start gap-1">
          {playable ? (
            <div className="min-w-0 max-w-md flex-1 overflow-hidden rounded-lg border border-line bg-surface">
              {playing ? (
                <div
                  className="relative w-full overflow-hidden border-b border-line bg-bg"
                  style={{ aspectRatio: String(playable.aspectRatio) }}
                >
                  {playable.kind === "embed" ? (
                    <iframe
                      src={playable.playUrl}
                      title={preview.title || `${site} video`}
                      className="h-full w-full border-0"
                      sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                      allowFullScreen
                      referrerPolicy="strict-origin-when-cross-origin"
                    />
                  ) : (
                    <video
                      src={playable.streamUrl}
                      poster={preview.image ? server.mediaUrl(preview.image) : undefined}
                      controls
                      autoPlay
                      playsInline
                      preload="metadata"
                      className="h-full w-full object-contain"
                    >
                      <a
                        href={playable.streamUrl}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                      >
                        {preview.title || "video"}
                      </a>
                    </video>
                  )}
                </div>
              ) : preview.image ? (
                <button
                  type="button"
                  onClick={() => setPlaying(true)}
                  aria-label={preview.title ? `Play ${preview.title}` : `Play video from ${site}`}
                  className="group/video relative block w-full overflow-hidden border-b border-line bg-raised text-left"
                  style={{ aspectRatio: String(playable.aspectRatio) }}
                >
                  <img
                    src={server.mediaUrl(preview.image)}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute inset-0 flex items-center justify-center bg-scrim/45 transition-colors group-hover/video:bg-scrim/60">
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-3 py-1.5 text-xs font-medium text-fg shadow-md">
                      <Play className="size-3.5 fill-current text-accent" aria-hidden="true" />
                      <span>Play</span>
                    </span>
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setPlaying(true)}
                  aria-label={preview.title ? `Play ${preview.title}` : `Play video from ${site}`}
                  className="flex w-full items-center justify-between gap-2 border-b border-line bg-raised/60 px-3 py-3 text-left transition-colors hover:bg-raised"
                >
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg">
                    <Play className="size-3.5 fill-current text-accent" aria-hidden="true" />
                    <span>Play video</span>
                  </span>
                  <span className="truncate font-mono text-[0.7rem] text-faint">
                    {playable.host}
                  </span>
                </button>
              )}
              <a
                href={preview.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="block space-y-0.5 px-3 py-2 transition-colors hover:bg-raised/60"
              >
                <div className="truncate text-[0.7rem] text-faint">{site}</div>
                {preview.title && (
                  <div
                    className="line-clamp-2 text-sm font-medium text-fg"
                    style={{ color: userColor(preview.url, "var(--fg)") }}
                  >
                    {preview.title}
                  </div>
                )}
                {preview.description && (
                  <div className="line-clamp-3 text-xs text-muted">{preview.description}</div>
                )}
              </a>
            </div>
          ) : (
            <a
              href={preview.url}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="block min-w-0 max-w-md flex-1 overflow-hidden rounded-lg border border-line bg-surface transition-colors hover:border-accent/60"
            >
              {preview.image && (
                <img
                  src={server.mediaUrl(preview.image)}
                  alt=""
                  loading="lazy"
                  className="max-h-48 w-full object-cover"
                />
              )}
              <div className="space-y-0.5 px-3 py-2">
                <div className="truncate text-[0.7rem] text-faint">{site}</div>
                {preview.title && (
                  <div
                    className="line-clamp-2 text-sm font-medium text-fg"
                    style={{ color: userColor(preview.url, "var(--fg)") }}
                  >
                    {preview.title}
                  </div>
                )}
                {preview.description && (
                  <div className="line-clamp-3 text-xs text-muted">{preview.description}</div>
                )}
              </div>
            </a>
          )}
        </div>
      )}
    </div>
  );
}
