import { useMemo } from "react";
import { Maximize2, MessageSquare } from "lucide-react";
import { Button, Centered, IconButton, Select, Spinner } from "../ui";
import Markdown from "../components/Markdown";
import { UserAvatar, useAvatars } from "../lib/avatars";
import { byName, isChat } from "../lib/channels";
import { userColor } from "../lib/scheme";
import { Time } from "../lib/time";
import type { Channel, ThreadItem } from "../lib/types";

const sigil = { text: "#", voice: "", dm: "@", group: "" };

export default function Threads({
  channelId,
  onChannelChange,
  threads,
  hasMore,
  loading,
  loadingMore,
  channels,
  collapsed,
  onToggleImages,
  onLoadOlder,
  onOpen,
}: {
  channelId: string;
  onChannelChange: (value: string) => void;
  threads: ThreadItem[];
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  channels: Channel[];
  collapsed: Set<number>;
  onToggleImages: (id: number) => void;
  onLoadOlder: () => void;
  onOpen: (item: ThreadItem, fullView?: boolean) => void;
}) {
  const { enabled: showAvatars } = useAvatars();
  const channelOptions = useMemo(() => {
    const texts = channels.filter((c) => c.type === "text").sort(byName);
    const dms = channels.filter((c) => c.type === "dm" || c.type === "group").sort(byName);
    return [
      { value: "all", label: "all channels" },
      ...[...texts, ...dms].filter(isChat).map((c) => ({
        value: String(c.id),
        label: `${sigil[c.type]}${c.name}`,
      })),
    ];
  }, [channels]);

  const filtered = channelId !== "all";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2.5 md:px-4">
        <Select
          ariaLabel="filter threads by channel"
          value={channelId}
          onChange={onChannelChange}
          options={channelOptions}
          className="w-48 max-md:min-w-0 max-md:flex-1"
        />
        {filtered && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChannelChange("all")}>
            clear
          </Button>
        )}
      </div>

      {loading && threads.length === 0 ? (
        <Centered>
          <Spinner />
        </Centered>
      ) : threads.length === 0 ? (
        <Centered>
          {filtered
            ? "no threads in this channel yet."
            : "no threads yet. start a thread on any message to see it here."}
        </Centered>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-line">
          {threads.map((item) => {
            const { message: m, channel } = item;
            const action = m.body.startsWith("/me ") ? m.body.slice(4) : null;
            const count = m.threadCount ?? 0;
            return (
              <div
                key={m.id}
                data-thread-item-id={m.id}
                onClick={(e) => {
                  if (!window.getSelection()?.isCollapsed) return;
                  if ((e.target as HTMLElement).closest("a,button,video")) return;
                  onOpen(item, false);
                }}
                className="cursor-pointer px-3 py-2.5 transition-colors hover:bg-raised md:px-4"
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
                    <span className="min-w-0 truncate text-muted">
                      {sigil[channel.type]}
                      {channel.name}
                    </span>
                    <Time ts={m.createdAt} className="shrink-0 text-[0.7rem] text-faint" />
                    {!!m.editedAt && (
                      <span className="shrink-0 text-[0.7rem] text-faint">(edited)</span>
                    )}
                  </button>
                  <IconButton
                    label="open thread in full view"
                    size="sm"
                    className="max-md:hidden"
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
                    <Time ts={m.threadLastAt} className="shrink-0 text-[0.7rem] text-faint" />
                  )}
                </div>
              </div>
            );
          })}
          {hasMore && (
            <div className="px-3 py-2 md:px-4">
              <Button variant="ghost" size="sm" disabled={loadingMore} onClick={onLoadOlder}>
                {loadingMore ? "loading…" : "older threads"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
