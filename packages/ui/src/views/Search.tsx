import { useMemo, useRef } from "react";
import { MessageSquare, Search as SearchIcon, X } from "lucide-react";
import { Button, Centered, IconButton, Select, Spinner, TextInput } from "../ui";
import Markdown from "../components/Markdown";
import { UserAvatar, useAvatars } from "../lib/avatars";
import { byName, isChat } from "../lib/channels";
import { userColor } from "../lib/scheme";
import { Time } from "../lib/time";
import type { Channel, SearchResult, UserSummary } from "../lib/types";

const sigil = { text: "#", voice: "", dm: "@", group: "" };

export default function Search({
  query,
  onQueryChange,
  channelId,
  onChannelChange,
  author,
  onAuthorChange,
  results,
  hasMore,
  loading,
  loadingMore,
  searched,
  hasFilter,
  channels,
  users,
  collapsed,
  onToggleImages,
  onSubmit,
  onClear,
  onLoadOlder,
  onOpen,
  active = true,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  channelId: string;
  onChannelChange: (value: string) => void;
  author: string;
  onAuthorChange: (value: string) => void;
  results: SearchResult[];
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  searched: boolean;
  hasFilter: boolean;
  channels: Channel[];
  users: UserSummary[];
  collapsed: Set<number>;
  onToggleImages: (id: number) => void;
  onSubmit: () => void;
  onClear: () => void;
  onLoadOlder: () => void;
  onOpen: (result: SearchResult) => void;
  active?: boolean;
}) {
  const { enabled: showAvatars } = useAvatars();
  const inputRef = useRef<HTMLInputElement>(null);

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

  const authorOptions = useMemo(
    () => [
      { value: "all", label: "all people" },
      ...[...users]
        .sort((a, b) => a.username.localeCompare(b.username))
        .map((u) => ({ value: u.username, label: u.username })),
    ],
    [users],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form
        className="flex shrink-0 flex-col gap-2 border-b border-line px-3 py-2.5 md:flex-row md:items-center md:px-4"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <div className="relative min-w-0 flex-1">
          <SearchIcon
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
          />
          <TextInput
            ref={inputRef}
            autoFocus={active}
            value={query}
            onValueChange={onQueryChange}
            placeholder="search messages"
            aria-label="search messages"
            className="pr-8 pl-8"
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                onQueryChange("");
              }
            }}
          />
          {query && (
            <IconButton
              label="clear search query"
              size="sm"
              className="absolute top-1/2 right-1 -translate-y-1/2 text-faint"
              onClick={() => {
                onQueryChange("");
                inputRef.current?.focus();
              }}
            >
              <X />
            </IconButton>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Select
            ariaLabel="filter by channel"
            value={channelId}
            onChange={onChannelChange}
            options={channelOptions}
            className="w-40 max-md:min-w-0 max-md:flex-1"
          />
          <Select
            ariaLabel="filter by author"
            value={author}
            onChange={onAuthorChange}
            options={authorOptions}
            className="w-36 max-md:min-w-0 max-md:flex-1"
          />
          {hasFilter && (
            <Button type="button" variant="ghost" size="sm" onClick={onClear}>
              clear
            </Button>
          )}
        </div>
      </form>

      {!hasFilter ? (
        <Centered>search messages across your channels and threads.</Centered>
      ) : loading && results.length === 0 ? (
        <Centered>
          <Spinner />
        </Centered>
      ) : searched && results.length === 0 ? (
        <Centered>no matching messages.</Centered>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto py-2">
          {results.map((result) => {
            const { message: m, channel } = result;
            const action = m.body.startsWith("/me ") ? m.body.slice(4) : null;
            const isThreadReply = (m.threadRootId ?? 0) > 0;
            const replyCount = m.threadCount ?? 0;
            return (
              <div
                key={m.id}
                data-search-msg-id={m.id}
                onClick={(e) => {
                  if (!window.getSelection()?.isCollapsed) return;
                  if ((e.target as HTMLElement).closest("a,button,video")) return;
                  onOpen(result);
                }}
                className="cursor-pointer px-3 py-1.5 hover:bg-raised md:px-4"
              >
                <button
                  type="button"
                  onClick={() => onOpen(result)}
                  className="flex w-full items-center gap-2 text-left text-sm"
                >
                  {showAvatars && <UserAvatar username={m.username} userId={m.userId} size={16} />}
                  <span
                    className="shrink-0 font-medium"
                    style={{ color: userColor(m.username, "var(--accent)") }}
                  >
                    {m.username}
                  </span>
                  <span className="min-w-0 truncate text-muted">
                    {sigil[channel.type]}
                    {channel.name}
                  </span>
                  {isThreadReply ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-accent">
                      <MessageSquare size={12} aria-hidden="true" />
                      in thread
                    </span>
                  ) : replyCount > 0 ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-faint">
                      <MessageSquare size={12} aria-hidden="true" />
                      {replyCount} {replyCount === 1 ? "reply" : "replies"}
                    </span>
                  ) : null}
                  <Time ts={m.createdAt} className="shrink-0 text-[0.7rem] text-faint" />
                </button>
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
              </div>
            );
          })}
          {hasMore && (
            <div className="px-3 py-2 md:px-4">
              <Button variant="ghost" size="sm" disabled={loadingMore} onClick={onLoadOlder}>
                {loadingMore ? "loading…" : "older results"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
