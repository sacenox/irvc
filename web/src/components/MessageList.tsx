import { Fragment, useEffect, useLayoutEffect, useRef } from "react";
import { CornerDownRight, MessageSquare, MoreHorizontal } from "lucide-react";
import { cn } from "cn";
import { Button, IconButton, TextArea } from "@/ui";
import { useEmojis } from "../lib/emoji";
import { groupMentions } from "../lib/mentions";
import type { GroupMention, Message, Reaction } from "../lib/types";
import { Time, dayKey, formatDay } from "../lib/time";
import LinkPreview from "./LinkPreview";
import Markdown from "./Markdown";
import { userColor } from "../lib/scheme";

const topZone = 200;

export function isMentioned(body: string, username: string) {
  return new RegExp(`(^|[^\\w-])@${username}(?![\\w-])`, "i").test(body);
}

function mentions(m: Message, username: string, muted: GroupMention[]) {
  if (m.body.startsWith("/me ")) return false;
  const direct = !groupMentions.some((kind) => kind === username.toLowerCase());
  if (direct && isMentioned(m.body, username)) return true;
  return (
    m.username !== username &&
    groupMentions.some((kind) => !muted.includes(kind) && isMentioned(m.body, kind))
  );
}

export default function MessageList({
  messages,
  hasMore,
  loadingOlder,
  hasNewer = false,
  loadingNewer = false,
  username,
  mutedMentions,
  collapsed,
  previewCollapsed,
  hidePreviews,
  editing,
  activeId,
  highlightedId,
  jumpTarget,
  onSelect,
  onReact,
  onJumpTo,
  onOpenThread,
  onLoadOlder,
  onLoadNewer,
  onToggleImages,
  onTogglePreview,
  onRemovePreview,
  onEditBody,
  onCancelEdit,
  onSaveEdit,
}: {
  messages: Message[];
  hasMore: boolean;
  loadingOlder: boolean;
  hasNewer?: boolean;
  loadingNewer?: boolean;
  username: string;
  mutedMentions: GroupMention[];
  collapsed: Set<number>;
  previewCollapsed: (id: number) => boolean;
  hidePreviews: boolean;
  editing: { id: number; body: string } | null;
  activeId: number | null;
  highlightedId?: number | null;
  jumpTarget?: { id: number; seq: number } | null;
  onSelect: (msg: Message, anchor: HTMLElement) => void;
  onReact?: (msg: Message, reaction: Reaction) => void;
  onJumpTo?: (id: number) => void;
  onOpenThread?: (msg: Message) => void;
  onLoadOlder: () => void;
  onLoadNewer?: () => void;
  onToggleImages: (id: number) => void;
  onTogglePreview: (id: number) => void;
  onRemovePreview: (msg: Message) => void;
  onEditBody: (body: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const pinned = useRef<number | null>(null);
  const gap = useRef(0);
  const handledJump = useRef(0);
  const jumpPending = useRef(false);
  jumpPending.current =
    jumpTarget !== null && jumpTarget !== undefined && jumpTarget.seq !== handledJump.current;

  const measure = () => {
    const el = list.current;
    if (el) gap.current = el.scrollHeight - el.clientHeight - el.scrollTop;
  };

  const pin = () => {
    const el = list.current;
    if (!el || !stick.current || jumpPending.current) return;
    el.scrollTop = el.scrollHeight;
    pinned.current = el.scrollTop;
    measure();
  };

  const head = useRef(messages[0]?.id);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const id = messages[0]?.id;
    if (jumpTarget && jumpTarget.seq !== handledJump.current) {
      const target = el.querySelector<HTMLElement>(`[data-msg-id="${jumpTarget.id}"]`);
      if (target) {
        handledJump.current = jumpTarget.seq;
        jumpPending.current = false;
        stick.current = false;
        pinned.current = null;
        const elRect = el.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const targetTop = targetRect.top - elRect.top + el.scrollTop;
        el.scrollTop = Math.max(0, targetTop - (el.clientHeight - target.offsetHeight) / 2);
      }
      head.current = id;
      measure();
      return;
    }
    const older =
      id !== undefined &&
      head.current !== undefined &&
      id < head.current &&
      messages.some((m) => m.id === head.current);
    if (older) {
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - gap.current);
      pinned.current = el.scrollTop;
    } else pin();
    head.current = id;
    measure();
  });

  const paging = useRef({
    hasMore,
    loadingOlder,
    onLoadOlder,
    hasNewer,
    loadingNewer,
    onLoadNewer,
  });
  paging.current = { hasMore, loadingOlder, onLoadOlder, hasNewer, loadingNewer, onLoadNewer };

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const loadOlder = () => {
      const { hasMore, loadingOlder, onLoadOlder } = paging.current;
      if (!hasMore || loadingOlder || jumpPending.current) return;
      if (el.scrollTop > topZone && el.scrollHeight > el.clientHeight) return;
      onLoadOlder();
    };
    const loadNewer = () => {
      const { hasNewer, loadingNewer, onLoadNewer } = paging.current;
      if (!hasNewer || loadingNewer || !onLoadNewer || jumpPending.current) return;
      const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (remaining > topZone && el.scrollHeight > el.clientHeight) return;
      onLoadNewer();
    };
    const ro = new ResizeObserver(() => {
      pin();
      loadOlder();
      loadNewer();
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    const onMedia = () => pin();
    const onScroll = () => {
      const atBottom =
        !paging.current.hasNewer && el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
      if (pinned.current === null || Math.abs(el.scrollTop - pinned.current) > 1.5) {
        stick.current = atBottom;
        if (!atBottom) pinned.current = null;
        measure();
      }
      loadOlder();
      loadNewer();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("load", onMedia, true);
    el.addEventListener("loadedmetadata", onMedia, true);
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("load", onMedia, true);
      el.removeEventListener("loadedmetadata", onMedia, true);
    };
  }, []);

  return (
    <div
      ref={list}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2 [overflow-anchor:none] [scrollbar-gutter:stable]"
    >
      <div>
        {loadingOlder && (
          <div className="py-2 text-center text-[0.7rem] text-faint">loading older messages…</div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const action = m.body.startsWith("/me ") ? m.body.slice(4) : null;
          const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
          const grouped =
            !action &&
            !newDay &&
            !m.replyTo &&
            prev !== undefined &&
            !prev.body.startsWith("/me ") &&
            prev.username === m.username &&
            m.createdAt - prev.createdAt < 300;
          const adjacentReply = Boolean(
            m.replyTo && !m.replyTo.deleted && !newDay && prev && m.replyTo.id === prev.id,
          );
          return (
            <Fragment key={m.id}>
              {newDay && <DaySeparator ts={m.createdAt} />}
              <Row
                message={m}
                action={action}
                grouped={grouped}
                adjacentReply={adjacentReply}
                username={username}
                mentioned={mentions(m, username, mutedMentions)}
                active={activeId === m.id}
                highlighted={highlightedId === m.id}
                editing={editing?.id === m.id}
                editBody={editing?.body ?? ""}
                collapsed={collapsed.has(m.id)}
                previewCollapsed={previewCollapsed(m.id)}
                hidePreviews={hidePreviews}
                onSelect={(anchor) => onSelect(m, anchor)}
                onReact={onReact ? (r) => onReact(m, r) : undefined}
                onJumpTo={onJumpTo}
                onOpenThread={onOpenThread ? () => onOpenThread(m) : undefined}
                onToggleImages={() => onToggleImages(m.id)}
                onTogglePreview={() => onTogglePreview(m.id)}
                onRemovePreview={m.username === username ? () => onRemovePreview(m) : undefined}
                onEditBody={onEditBody}
                onSaveEdit={onSaveEdit}
                onCancelEdit={onCancelEdit}
              />
            </Fragment>
          );
        })}
        {loadingNewer && (
          <div className="py-2 text-center text-[0.7rem] text-faint">loading newer messages…</div>
        )}
      </div>
    </div>
  );
}

function DaySeparator({ ts }: { ts: number }) {
  return (
    <div role="separator" className="flex items-center gap-3 px-3 py-2 md:px-4">
      <div className="h-px flex-1 bg-line" />
      <span className="text-[0.7rem] text-fg">{formatDay(ts)}</span>
      <div className="h-px flex-1 bg-line" />
    </div>
  );
}

function Row({
  message: m,
  action,
  grouped,
  adjacentReply,
  username,
  mentioned,
  active,
  highlighted,
  editing,
  editBody,
  collapsed,
  previewCollapsed,
  hidePreviews,
  onSelect,
  onReact,
  onJumpTo,
  onOpenThread,
  onToggleImages,
  onTogglePreview,
  onRemovePreview,
  onEditBody,
  onSaveEdit,
  onCancelEdit,
}: {
  message: Message;
  action: string | null;
  grouped: boolean;
  adjacentReply: boolean;
  username: string;
  mentioned: boolean;
  active: boolean;
  highlighted: boolean;
  editing: boolean;
  editBody: string;
  collapsed: boolean;
  previewCollapsed: boolean;
  hidePreviews: boolean;
  onSelect: (anchor: HTMLElement) => void;
  onReact?: (reaction: Reaction) => void;
  onJumpTo?: (id: number) => void;
  onOpenThread?: () => void;
  onToggleImages: () => void;
  onTogglePreview: () => void;
  onRemovePreview?: () => void;
  onEditBody: (body: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const { byName: customEmojis, showCustom } = useEmojis();

  useEffect(() => {
    if (editing) textarea.current?.focus();
  }, [editing]);

  const menuButton = (hidden: boolean) => (
    <IconButton
      label="message actions"
      size="sm"
      className={cn(
        "size-6 text-faint",
        active && "bg-raised text-fg",
        hidden && "pointer-events-none opacity-0 focus:pointer-events-auto focus:opacity-100",
      )}
      onClick={(e) => onSelect(e.currentTarget)}
    >
      <MoreHorizontal size={14} />
    </IconButton>
  );

  if (action) {
    return (
      <div
        data-msg-id={m.id}
        className={cn(
          "flex items-baseline gap-2 px-3 py-1 text-sm italic transition-colors md:px-4",
          highlighted && "bg-raised",
        )}
      >
        <span
          className="not-italic text-accent"
          style={{ color: userColor(m.username, "var(--accent)") }}
        >
          * {m.username}
        </span>
        <span className="min-w-0 flex-1">{action}</span>
        <Time ts={m.createdAt} className="text-[0.7rem] not-italic text-faint" />
      </div>
    );
  }

  const chips = [...chipsOf(m.reactions)].filter(([, who]) => who.length > 0);

  const isReply = Boolean(m.replyTo);

  return (
    <div
      data-msg-id={m.id}
      data-reply={isReply ? (adjacentReply ? "adjacent" : "quoted") : undefined}
      onClick={(e) => {
        if (!window.getSelection()?.isCollapsed) return;
        if ((e.target as HTMLElement).closest("a,button,video")) return;
        onSelect(e.currentTarget);
      }}
      className={cn(
        "group relative flex gap-2 px-3 py-0.5 transition-colors md:px-4",
        isReply && "py-1",
        mentioned
          ? "bg-accent/10"
          : active || highlighted
            ? "bg-raised"
            : isReply && "bg-surface/55",
      )}
    >
      <div
        className={cn(
          "min-w-0 flex-1",
          isReply && "ml-2 border-l-2 border-line pl-2.5 md:ml-3 md:pl-3",
        )}
      >
        {m.replyTo && !adjacentReply && (
          <div className="flex items-center gap-1.5 pb-0.5 text-xs text-faint">
            <CornerDownRight size={12} className="shrink-0" />
            {m.replyTo.deleted ? (
              <span className="italic">original message deleted</span>
            ) : (
              <button
                type="button"
                onClick={() => onJumpTo?.(m.replyTo!.id)}
                className="flex min-w-0 items-baseline gap-1.5 text-left hover:text-fg"
              >
                <span
                  className="shrink-0 font-medium"
                  style={{ color: userColor(m.replyTo.username ?? "", "var(--accent)") }}
                >
                  {m.replyTo.username}
                </span>
                <span className="min-w-0 truncate text-muted">{m.replyTo.body}</span>
              </button>
            )}
          </div>
        )}
        {!grouped && (
          <div className="flex items-baseline gap-2">
            {adjacentReply && m.replyTo && (
              <button
                type="button"
                aria-label={`reply to ${m.replyTo.username ?? "previous message"}`}
                title={`Replying to ${m.replyTo.username ?? "previous message"}`}
                onClick={() => onJumpTo?.(m.replyTo!.id)}
                className="inline-flex shrink-0 items-center self-center text-faint hover:text-fg"
              >
                <CornerDownRight size={12} />
              </button>
            )}
            <span
              className="text-sm font-semibold text-accent"
              style={{ color: userColor(m.username, "var(--accent)") }}
            >
              {m.username}
            </span>
            <Time ts={m.createdAt} className="text-[0.7rem] text-faint" />
            {!!m.editedAt && <span className="text-[0.7rem] text-faint">(edited)</span>}
            <span className="ml-auto -my-0.5">{menuButton(false)}</span>
          </div>
        )}
        {editing ? (
          <div className="py-1 pl-5 md:pl-8">
            <TextArea
              ref={textarea}
              autoResize
              rows={1}
              value={editBody}
              onValueChange={onEditBody}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  onCancelEdit();
                } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  onSaveEdit();
                }
              }}
              className="max-h-[200px]"
            />
            <div className="flex gap-1 pt-1">
              <Button variant="ghost" size="sm" onClick={onCancelEdit}>
                cancel
              </Button>
              <Button variant="primary" size="sm" onClick={onSaveEdit}>
                save
              </Button>
            </div>
          </div>
        ) : (
          <div className="md pl-5 md:pl-8">
            <Markdown text={m.body} collapsed={collapsed} onToggle={onToggleImages} />
          </div>
        )}
        {!editing && !hidePreviews && m.preview?.kind === "card" && (
          <LinkPreview
            preview={m.preview}
            collapsed={previewCollapsed}
            onToggle={onTogglePreview}
            onRemove={onRemovePreview}
            pinned={active}
          />
        )}
        {grouped && <span className="absolute top-0 right-2 md:right-3">{menuButton(true)}</span>}
        {chips.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-1 pl-5 md:pl-8">
            {chips.map(([key, who]) => {
              const customName =
                key.startsWith(":") && key.endsWith(":") && key.length > 2 ? key.slice(1, -1) : "";
              const customEmoji =
                customName && showCustom ? customEmojis.get(customName) : undefined;
              return (
                <button
                  key={key}
                  type="button"
                  title={`${key} — ${who.join(", ")}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onReact) onReact(key);
                    else onSelect(e.currentTarget);
                  }}
                  className={cn("chip", who.includes(username) && "chip-active")}
                >
                  <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
                    {customEmoji ? (
                      <img src={customEmoji.url} alt={key} className="size-3.5 object-contain" />
                    ) : (
                      <span className="text-[13px] leading-none">{key}</span>
                    )}
                  </span>
                  <span className="font-mono text-[0.7rem] tabular-nums">{who.length}</span>
                </button>
              );
            })}
          </div>
        )}
        {onOpenThread && (m.threadCount ?? 0) > 0 && (
          <div className="pt-1 pl-5 md:pl-8">
            <button
              type="button"
              onClick={onOpenThread}
              className="inline-flex max-w-full items-center gap-1.5 rounded px-1.5 py-0.5 -ml-1.5 text-xs transition-colors hover:bg-raised"
            >
              <MessageSquare size={13} className="shrink-0 text-accent" />
              <span className="shrink-0 font-medium tabular-nums text-accent">
                {m.threadCount} {m.threadCount === 1 ? "reply" : "replies"}
              </span>
              {m.threadUsers && m.threadUsers.length > 0 && (
                <span className="truncate text-muted">{m.threadUsers.join(", ")}</span>
              )}
              {!!m.threadLastAt && (
                <Time ts={m.threadLastAt} className="shrink-0 text-[0.7rem] text-faint" />
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function chipsOf(reactions?: Record<string, string[]>) {
  return Object.entries(reactions ?? {}) as [Reaction, string[]][];
}
