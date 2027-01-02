import type { CSSProperties } from "react";
import { Maximize2, MessageSquare, X } from "lucide-react";
import { Button, Centered, IconButton, Spinner } from "../ui";
import { UserAvatar, useAvatars } from "../lib/avatars";
import { userColor } from "../lib/scheme";
import { Time } from "../lib/time";
import type { ThreadItem } from "../lib/types";
import Markdown from "./Markdown";
import { ThreadResizeHandle } from "./ThreadPane";

export default function ChannelThreadsPane({
  threads,
  hasMore,
  loading,
  loadingMore,
  collapsed,
  width,
  onWidthChange,
  onWidthCommit,
  onToggleImages,
  onLoadOlder,
  onOpen,
  onClose,
}: {
  threads: ThreadItem[];
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  collapsed: Set<number>;
  width: number;
  onWidthChange: (width: number) => void;
  onWidthCommit: (width: number) => void;
  onToggleImages: (id: number) => void;
  onLoadOlder: () => void;
  onOpen: (item: ThreadItem, fullView?: boolean) => void;
  onClose: () => void;
}) {
  const { enabled: showAvatars } = useAvatars();
  return (
    <aside
      aria-label="channel threads"
      style={{ "--thread-width": `${width}px` } as CSSProperties}
      className="relative flex w-full shrink-0 flex-col border-l border-line bg-surface max-lg:absolute max-lg:inset-0 max-lg:z-20 max-lg:shadow-xl lg:relative lg:w-[var(--thread-width)] lg:min-w-[280px] lg:max-w-[calc(100%-320px)]"
    >
      <ThreadResizeHandle
        width={width}
        onWidthChange={onWidthChange}
        onWidthCommit={onWidthCommit}
      />

      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line px-2 md:px-3">
        <MessageSquare size={16} className="shrink-0 text-faint" />
        <span className="truncate text-sm font-medium">threads</span>
        <IconButton label="close channel threads" size="sm" className="ml-auto" onClick={onClose}>
          <X />
        </IconButton>
      </div>

      {loading && threads.length === 0 ? (
        <Centered>
          <Spinner />
        </Centered>
      ) : threads.length === 0 ? (
        <Centered>no threads in this channel yet.</Centered>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-line">
          {threads.map((item) => {
            const m = item.message;
            const action = m.body.startsWith("/me ") ? m.body.slice(4) : null;
            const count = m.threadCount ?? 0;
            return (
              <div
                key={m.id}
                data-channel-thread-id={m.id}
                onClick={(e) => {
                  if (!window.getSelection()?.isCollapsed) return;
                  if ((e.target as HTMLElement).closest("a,button,video")) return;
                  onOpen(item, false);
                }}
                className="cursor-pointer px-3 py-2.5 transition-colors hover:bg-raised"
              >
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpen(item, false)}
                    className={
                      showAvatars
                        ? "flex min-w-0 flex-1 items-center gap-2 text-left text-sm"
                        : "flex min-w-0 flex-1 items-baseline gap-2 text-left text-sm"
                    }
                  >
                    {showAvatars && (
                      <UserAvatar username={m.username} userId={m.userId} size={16} />
                    )}
                    <span
                      className="shrink-0 font-semibold"
                      style={{ color: userColor(m.username, "var(--accent)") }}
                    >
                      {m.username}
                    </span>
                    <Time ts={m.createdAt} className="shrink-0 text-[0.7rem] text-faint" />
                    {!!m.editedAt && (
                      <span className="shrink-0 text-[0.7rem] text-faint">(edited)</span>
                    )}
                  </button>
                  <IconButton
                    label="open thread in full view"
                    size="sm"
                    className="max-lg:hidden"
                    onClick={() => onOpen(item, true)}
                  >
                    <Maximize2 />
                  </IconButton>
                </div>
                {action ? (
                  <div className="pt-0.5 text-sm italic text-fg">
                    * {m.username} {action}
                  </div>
                ) : (
                  <div className="md pt-0.5">
                    <Markdown
                      text={m.body}
                      collapsed={collapsed.has(m.id)}
                      onToggle={() => onToggleImages(m.id)}
                    />
                  </div>
                )}
                <div className="flex items-center gap-1.5 pt-1.5 text-xs">
                  {showAvatars && m.threadUsers && m.threadUsers.length > 0 ? (
                    <span className="inline-flex shrink-0 items-center gap-0.5">
                      {m.threadUsers.slice(0, 3).map((name) => (
                        <UserAvatar key={name} username={name} size={16} />
                      ))}
                    </span>
                  ) : (
                    <MessageSquare size={13} className="shrink-0 text-accent" />
                  )}
                  <span className="shrink-0 font-medium tabular-nums text-accent">
                    {count} {count === 1 ? "reply" : "replies"}
                  </span>
                  {m.threadUsers && m.threadUsers.length > 0 && (
                    <span className="min-w-0 truncate text-muted">{m.threadUsers.join(", ")}</span>
                  )}
                  {!!m.threadLastAt && (
                    <Time
                      ts={m.threadLastAt}
                      className="ml-auto shrink-0 text-[0.7rem] text-faint"
                    />
                  )}
                </div>
              </div>
            );
          })}
          {hasMore && (
            <div className="px-3 py-2">
              <Button variant="ghost" size="sm" disabled={loadingMore} onClick={onLoadOlder}>
                {loadingMore ? "loading…" : "older threads"}
              </Button>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
