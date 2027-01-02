import { cn } from "cn";
import { Button, Centered, Dot } from "../ui";
import Markdown from "../components/Markdown";
import { UserAvatar, useAvatars } from "../lib/avatars";
import { userColor } from "../lib/scheme";
import { Time } from "../lib/time";
import type { Mention } from "../lib/types";

const sigil = { text: "#", voice: "", dm: "@", group: "" };

export default function Mentions({
  mentions,
  hasMore,
  collapsed,
  onToggleImages,
  onLoadOlder,
  onOpen,
}: {
  mentions: Mention[];
  hasMore: boolean;
  collapsed: Set<number>;
  onToggleImages: (id: number) => void;
  onLoadOlder: () => void;
  onOpen: (mention: Mention) => void;
}) {
  const { enabled: showAvatars } = useAvatars();
  if (mentions.length === 0 && !hasMore)
    return (
      <Centered>
        no mentions yet. write @name, @everyone or @here in a message to make one.
      </Centered>
    );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto py-2">
      {mentions.map((item) => {
        const { message: m, channel, unread } = item;
        return (
          <div
            key={m.id}
            onClick={(e) => {
              if (!window.getSelection()?.isCollapsed) return;
              if ((e.target as HTMLElement).closest("a,button,video")) return;
              onOpen(item);
            }}
            className="cursor-pointer px-3 py-1 hover:bg-raised md:px-4"
          >
            <button
              type="button"
              onClick={() => onOpen(item)}
              className="flex w-full items-center gap-2 text-left text-sm"
            >
              <Dot on className={cn(!unread && "invisible")} />
              {showAvatars && <UserAvatar username={m.username} userId={m.userId} size={16} />}
              <span
                className="font-medium"
                style={{ color: userColor(m.username, "var(--accent)") }}
              >
                {m.username}
              </span>
              <span className="min-w-0 truncate text-muted">
                {sigil[channel.type]}
                {channel.name}
              </span>
              {!!m.threadRootId && <span className="shrink-0 text-xs text-faint">thread</span>}
              <Time ts={m.createdAt} className="shrink-0 text-[0.7rem] text-faint" />
            </button>
            <div className="md pl-4">
              <Markdown
                text={m.body}
                collapsed={collapsed.has(m.id)}
                onToggle={() => onToggleImages(m.id)}
              />
            </div>
          </div>
        );
      })}
      {hasMore && (
        <div className="px-3 py-2 md:px-4">
          <Button variant="ghost" size="sm" onClick={onLoadOlder}>
            older mentions
          </Button>
        </div>
      )}
    </div>
  );
}
