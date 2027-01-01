import { Fragment, useEffect, useLayoutEffect, useRef } from "react";
import { CornerDownRight, MessageSquare, MoreHorizontal } from "lucide-react";
import { cn } from "cn";
import { Button, IconButton, TextArea } from "../ui";
import { UserAvatar, useAvatars } from "../lib/avatars";
import { useEmojis } from "../lib/emoji";
import { groupMentions } from "../lib/mentions";
import { useServer } from "../lib/server";
import type { GroupMention, Message, Reaction } from "../lib/types";
import { Time, dayKey, formatDay } from "../lib/time";
import LinkPreview from "./LinkPreview";
import Markdown from "./Markdown";
import { userColor } from "../lib/scheme";

const topZone = 200;

export type JumpTarget = {
  id: number;
  seq: number;
  smooth?: boolean;
};

type Anchor = {
  id: number;
  top: number;
};

type ScrollState = {
  stick: boolean;
  programmaticTop: number | null;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  anchor: Anchor | null;
  handledJump: number;
  jumpPending: boolean;
  smoothJumping: boolean;
  smoothTimer: number | null;
  wasHidden: boolean;
  onStickChange?: (atBottom: boolean) => void;
};

function findAnchor(el: HTMLElement): Anchor | null {
  const rows = el.querySelectorAll<HTMLElement>("[data-msg-id]");
  if (rows.length === 0) return null;
  const elRect = el.getBoundingClientRect();
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].getBoundingClientRect().top < elRect.top) lo = mid + 1;
    else hi = mid;
  }
  let row = rows[Math.min(lo, rows.length - 1)];
  if (lo > 0 && lo < rows.length && row.getBoundingClientRect().top >= elRect.bottom) {
    row = rows[lo - 1];
  }
  const id = Number(row.dataset.msgId);
  if (!Number.isFinite(id)) return null;
  return { id, top: row.getBoundingClientRect().top - elRect.top };
}

function syncMetrics(el: HTMLDivElement, s: ScrollState) {
  s.scrollTop = el.scrollTop;
  s.scrollHeight = el.scrollHeight;
  s.clientHeight = el.clientHeight;
}

function setStick(el: HTMLDivElement, s: ScrollState, next: boolean) {
  if (s.stick !== next) s.onStickChange?.(next);
  s.stick = next;
  el.style.overflowAnchor = next ? "none" : "auto";
  if (next) s.anchor = null;
}

function clearSmoothJump(s: ScrollState) {
  s.smoothJumping = false;
  if (s.smoothTimer !== null) {
    clearTimeout(s.smoothTimer);
    s.smoothTimer = null;
  }
}

function pinToBottom(el: HTMLDivElement, s: ScrollState) {
  if (!s.stick || s.jumpPending || s.smoothJumping) return;
  const prevTop = el.scrollTop;
  el.scrollTop = el.scrollHeight;
  if (Math.abs(el.scrollTop - prevTop) >= 0.5) {
    s.programmaticTop = el.scrollTop;
  }
  syncMetrics(el, s);
}

function restoreAnchor(el: HTMLDivElement, s: ScrollState, force: boolean) {
  if (s.stick || s.jumpPending || s.smoothJumping) return;
  if (
    !force &&
    Math.abs(el.scrollHeight - s.scrollHeight) < 0.5 &&
    Math.abs(el.clientHeight - s.clientHeight) < 0.5
  ) {
    return;
  }
  const current = s.anchor;
  if (!current) {
    syncMetrics(el, s);
    s.anchor = findAnchor(el);
    return;
  }
  const row = el.querySelector<HTMLElement>(`[data-msg-id="${current.id}"]`);
  if (!row) {
    syncMetrics(el, s);
    s.anchor = findAnchor(el);
    return;
  }
  const elTop = el.getBoundingClientRect().top;
  const delta = row.getBoundingClientRect().top - elTop - current.top;
  if (Math.abs(delta) >= 0.5) {
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const next = Math.min(maxScroll, Math.max(0, el.scrollTop + delta));
    if (Math.abs(next - el.scrollTop) >= 0.5) {
      el.scrollTop = next;
      s.programmaticTop = el.scrollTop;
    }
  }
  syncMetrics(el, s);
  s.anchor = { id: current.id, top: row.getBoundingClientRect().top - elTop };
}

type PagingState = {
  hasMore: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  hasNewer: boolean;
  loadingNewer: boolean;
  onLoadNewer?: () => void;
};

function checkPaging(el: HTMLDivElement, s: ScrollState, p: PagingState) {
  if (s.jumpPending || s.smoothJumping) return;
  if (
    p.hasMore &&
    !p.loadingOlder &&
    (el.scrollTop <= topZone || el.scrollHeight <= el.clientHeight)
  ) {
    p.onLoadOlder();
  }
  if (p.hasNewer && !p.loadingNewer && p.onLoadNewer) {
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (remaining <= topZone || el.scrollHeight <= el.clientHeight) {
      p.onLoadNewer();
    }
  }
}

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
  avatarStyle = "gutter",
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
  onEditBody,
  onCancelEdit,
  onSaveEdit,
  onStickChange,
}: {
  messages: Message[];
  avatarStyle?: "gutter" | "inline";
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
  jumpTarget?: JumpTarget | null;
  onSelect: (msg: Message, anchor: HTMLElement) => void;
  onReact?: (msg: Message, reaction: Reaction) => void;
  onJumpTo?: (id: number) => void;
  onOpenThread?: (msg: Message) => void;
  onLoadOlder: () => void;
  onLoadNewer?: () => void;
  onToggleImages: (id: number) => void;
  onTogglePreview: (id: number) => void;
  onEditBody: (body: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onStickChange?: (atBottom: boolean) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const scrollState = useRef<ScrollState>({
    stick: true,
    programmaticTop: null,
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    anchor: null,
    handledJump: 0,
    jumpPending: false,
    smoothJumping: false,
    smoothTimer: null,
    wasHidden: false,
  });
  scrollState.current.onStickChange = onStickChange;
  const jumpTargetRef = useRef(jumpTarget);
  jumpTargetRef.current = jumpTarget;
  const messageCountRef = useRef(messages.length);
  messageCountRef.current = messages.length;
  scrollState.current.jumpPending =
    jumpTarget !== null &&
    jumpTarget !== undefined &&
    jumpTarget.seq !== scrollState.current.handledJump;

  const paging = useRef<PagingState>({
    hasMore,
    loadingOlder,
    onLoadOlder,
    hasNewer,
    loadingNewer,
    onLoadNewer,
  });
  paging.current = { hasMore, loadingOlder, onLoadOlder, hasNewer, loadingNewer, onLoadNewer };

  const applyJump = (el: HTMLDivElement, s: ScrollState, targetJump: JumpTarget): boolean => {
    const target = el.querySelector<HTMLElement>(`[data-msg-id="${targetJump.id}"]`);
    if (!target) {
      if (messageCountRef.current > 0) {
        s.handledJump = targetJump.seq;
        s.jumpPending = false;
        return false;
      }
      syncMetrics(el, s);
      return true;
    }
    s.handledJump = targetJump.seq;
    s.jumpPending = false;
    clearSmoothJump(s);
    const elRect = el.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const targetTop = targetRect.top - elRect.top + el.scrollTop;
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const desired = Math.min(
      maxScroll,
      Math.max(0, targetTop - (el.clientHeight - target.offsetHeight) / 2),
    );
    const needsScroll = Math.abs(desired - el.scrollTop) >= 1;
    const atBottom = !paging.current.hasNewer && desired >= maxScroll - 1;
    setStick(el, s, atBottom);
    if (needsScroll) {
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (targetJump.smooth && !reduced) {
        s.smoothJumping = true;
        s.anchor = null;
        s.programmaticTop = null;
        s.smoothTimer = window.setTimeout(() => {
          clearSmoothJump(s);
          if (list.current) {
            syncMetrics(list.current, s);
            if (!s.stick) s.anchor = findAnchor(list.current);
            checkPaging(list.current, s, paging.current);
          }
        }, 800);
        el.scrollTo({ top: desired, behavior: "smooth" });
      } else {
        el.scrollTop = desired;
        s.programmaticTop = el.scrollTop;
        syncMetrics(el, s);
        if (!s.stick) s.anchor = findAnchor(el);
      }
    } else {
      syncMetrics(el, s);
      if (!s.stick) s.anchor = findAnchor(el);
    }
    return true;
  };
  const applyJumpRef = useRef(applyJump);
  applyJumpRef.current = applyJump;

  useLayoutEffect(() => {
    scrollState.current.onStickChange?.(true);
  }, []);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const s = scrollState.current;
    if (el.clientHeight === 0) {
      s.wasHidden = true;
      return;
    }
    const unhidden = s.wasHidden;
    s.wasHidden = false;
    el.style.overflowAnchor = s.stick ? "none" : "auto";

    if (jumpTarget && jumpTarget.seq !== s.handledJump) {
      if (applyJump(el, s, jumpTarget)) return;
    }

    if (s.stick && hasNewer) {
      setStick(el, s, false);
      s.anchor = findAnchor(el);
    }
    if (s.stick) {
      pinToBottom(el, s);
    } else {
      restoreAnchor(el, s, true);
    }
    if (unhidden) checkPaging(el, s, paging.current);
  }, [messages, hasNewer, loadingOlder, loadingNewer, jumpTarget, collapsed, hidePreviews]);

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const s = scrollState.current;
    const finishSmooth = () => {
      if (!s.smoothJumping) return;
      clearSmoothJump(s);
      if (el.clientHeight === 0) return;
      syncMetrics(el, s);
      if (!s.stick) s.anchor = findAnchor(el);
      checkPaging(el, s, paging.current);
    };
    const onLayout = () => {
      if (el.clientHeight === 0) {
        s.wasHidden = true;
        return;
      }
      const unhidden = s.wasHidden;
      s.wasHidden = false;
      const pending = jumpTargetRef.current;
      if (pending && pending.seq !== s.handledJump) {
        if (applyJumpRef.current(el, s, pending)) return;
      }
      if (s.stick) pinToBottom(el, s);
      else restoreAnchor(el, s, unhidden);
    };
    const ro = new ResizeObserver(() => {
      if (el.clientHeight === 0) {
        s.wasHidden = true;
        return;
      }
      onLayout();
      checkPaging(el, s, paging.current);
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    const onWheel = (e: WheelEvent) => {
      if (s.smoothJumping) {
        clearSmoothJump(s);
        if (!s.stick) s.anchor = findAnchor(el);
      }
      if (e.deltaY < 0 && el.scrollTop > 0) {
        s.programmaticTop = null;
        if (s.stick) {
          setStick(el, s, false);
          s.anchor = findAnchor(el);
        }
      }
    };
    const onUserInteract = () => {
      if (s.smoothJumping) {
        clearSmoothJump(s);
        if (!s.stick) s.anchor = findAnchor(el);
      }
    };
    const onScroll = () => {
      if (el.clientHeight === 0) {
        s.wasHidden = true;
        return;
      }
      if (s.smoothJumping) {
        syncMetrics(el, s);
        if (s.smoothTimer !== null) clearTimeout(s.smoothTimer);
        s.smoothTimer = window.setTimeout(finishSmooth, 150);
        return;
      }
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const remaining = maxScroll - el.scrollTop;
      const prevTop = s.scrollTop;
      const layoutChanged =
        Math.abs(el.scrollHeight - s.scrollHeight) >= 0.5 ||
        Math.abs(el.clientHeight - s.clientHeight) >= 0.5;
      const isProgrammatic =
        s.programmaticTop !== null && Math.abs(el.scrollTop - s.programmaticTop) < 1;
      if (isProgrammatic) {
        s.programmaticTop = null;
      }
      if (!isProgrammatic) {
        const movedUp = el.scrollTop < prevTop - 0.5;
        const movedDown =
          el.scrollTop > prevTop + 0.5 || (el.scrollTop > prevTop && remaining <= 0.5);
        if (movedUp && !(layoutChanged && remaining <= 1)) {
          setStick(el, s, false);
        } else if (!paging.current.hasNewer && remaining <= 4 && (movedDown || s.stick)) {
          setStick(el, s, true);
        } else if (remaining > 4 && !layoutChanged) {
          setStick(el, s, false);
        }
      }
      syncMetrics(el, s);
      if (!s.stick) s.anchor = findAnchor(el);
      checkPaging(el, s, paging.current);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("scrollend", finishSmooth, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onUserInteract, { passive: true });
    el.addEventListener("pointerdown", onUserInteract, { passive: true });
    el.addEventListener("load", onLayout, true);
    el.addEventListener("loadedmetadata", onLayout, true);
    return () => {
      clearSmoothJump(s);
      ro.disconnect();
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("scrollend", finishSmooth);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onUserInteract);
      el.removeEventListener("pointerdown", onUserInteract);
      el.removeEventListener("load", onLayout, true);
      el.removeEventListener("loadedmetadata", onLayout, true);
    };
  }, []);

  return (
    <div
      ref={list}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2 [scrollbar-gutter:stable]"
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
                avatarStyle={avatarStyle}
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
  avatarStyle,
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
  onEditBody,
  onSaveEdit,
  onCancelEdit,
}: {
  message: Message;
  avatarStyle: "gutter" | "inline";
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
  onEditBody: (body: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
}) {
  const server = useServer();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const { byName: customEmojis, showCustom } = useEmojis();
  const { enabled: showAvatars } = useAvatars();
  const useGutter = showAvatars && avatarStyle === "gutter";
  const bodyIndent = useGutter ? (grouped ? "pl-[38px]" : "") : "pl-5 md:pl-8";

  useEffect(() => {
    if (editing) textarea.current?.focus();
  }, [editing]);

  const menuButton = (quiet: boolean) => (
    <IconButton
      label="message actions"
      size="sm"
      className={cn(
        "msg-actions-trigger",
        active ? "bg-raised text-fg" : quiet ? "msg-actions-trigger-quiet" : "text-faint",
      )}
      onClick={(e) => onSelect(e.currentTarget)}
    >
      <MoreHorizontal className="msg-actions-icon" />
    </IconButton>
  );

  const chips = [...chipsOf(m.reactions)].filter(([, who]) => who.length > 0);

  const editForm = (
    <div className={cn("py-1", bodyIndent)}>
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
  );

  const chipsList = chips.length > 0 && (
    <div className={cn("flex flex-wrap gap-1 pt-1", bodyIndent)}>
      {chips.map(([key, who]) => {
        const customName =
          key.startsWith(":") && key.endsWith(":") && key.length > 2 ? key.slice(1, -1) : "";
        const customEmoji = customName && showCustom ? customEmojis.get(customName) : undefined;
        return (
          <button
            key={key}
            type="button"
            title={`${key} — ${who.join(", ")}`}
            onClick={(e) => {
              if (onReact) onReact(key);
              else onSelect(e.currentTarget);
            }}
            className={cn("chip", who.includes(username) && "chip-active")}
          >
            {customEmoji ? (
              <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
                <img
                  src={server.mediaUrl(customEmoji.url)}
                  alt={key}
                  className="size-3.5 object-contain"
                />
              </span>
            ) : customName ? (
              <span className="font-mono text-[0.7rem] leading-none">{key}</span>
            ) : (
              <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-[13px] leading-none">
                {key}
              </span>
            )}
            <span className="font-mono text-[0.7rem] tabular-nums">{who.length}</span>
          </button>
        );
      })}
    </div>
  );

  const threadSummary = onOpenThread && (m.threadCount ?? 0) > 0 && (
    <div className={cn("pt-1", bodyIndent)}>
      <button
        type="button"
        onClick={onOpenThread}
        className="inline-flex max-w-full items-center gap-1.5 rounded px-1.5 py-0.5 -ml-1.5 text-xs transition-colors hover:bg-raised"
      >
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
  );

  if (action) {
    return (
      <div
        data-msg-id={m.id}
        className={cn("msg-action-row group", (active || highlighted) && "bg-raised")}
      >
        {editing ? (
          editForm
        ) : (
          <div className="flex items-baseline gap-2 text-sm italic">
            <span
              className="not-italic text-accent"
              style={{ color: userColor(m.username, "var(--accent)") }}
            >
              * {m.username}
            </span>
            <span className="min-w-0 flex-1">{action}</span>
            <Time ts={m.createdAt} className="shrink-0 text-[0.7rem] not-italic text-faint" />
            {!!m.editedAt && (
              <span className="shrink-0 text-[0.7rem] not-italic text-faint">(edited)</span>
            )}
            <span className="msg-actions-slot not-italic">{menuButton(false)}</span>
          </div>
        )}
        {chipsList}
        {threadSummary}
      </div>
    );
  }

  const isReply = Boolean(m.replyTo);

  const headerRow = !grouped && (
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
      {showAvatars && avatarStyle === "inline" && (
        <UserAvatar username={m.username} userId={m.userId} size={16} className="self-center" />
      )}
      <span
        className="text-sm font-semibold text-accent"
        style={{ color: userColor(m.username, "var(--accent)") }}
      >
        {m.username}
      </span>
      <Time ts={m.createdAt} className="text-[0.7rem] text-faint" />
      {!!m.editedAt && <span className="text-[0.7rem] text-faint">(edited)</span>}
      {!editing && (
        <span className="msg-actions-slot ml-auto self-center">{menuButton(false)}</span>
      )}
    </div>
  );

  const messageContent = (
    <>
      {headerRow}
      {editing ? (
        editForm
      ) : (
        <div className={cn("md", bodyIndent, grouped && "msg-body-grouped")}>
          <Markdown text={m.body} collapsed={collapsed} onToggle={onToggleImages} />
        </div>
      )}
      {!editing && !hidePreviews && m.preview?.kind === "card" && (
        <LinkPreview
          preview={m.preview}
          collapsed={previewCollapsed}
          onToggle={onTogglePreview}
          className={bodyIndent}
        />
      )}
      {grouped && !editing && <span className="msg-actions-grouped">{menuButton(true)}</span>}
      {chipsList}
      {threadSummary}
    </>
  );

  return (
    <div
      data-msg-id={m.id}
      data-reply={isReply ? (adjacentReply ? "adjacent" : "quoted") : undefined}
      className={cn(
        "msg-row group",
        grouped && "msg-row-grouped",
        isReply && "msg-row-reply",
        useGutter && !grouped && "mt-1",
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
                className={cn(
                  "flex min-w-0 gap-1.5 text-left hover:text-fg",
                  showAvatars ? "items-center" : "items-baseline",
                )}
              >
                {showAvatars && m.replyTo.username && (
                  <UserAvatar username={m.replyTo.username} size={16} />
                )}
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
        {useGutter && !grouped ? (
          <div className="flex items-start gap-[10px]">
            <div className="w-[28px] shrink-0 pt-0.5">
              <UserAvatar username={m.username} userId={m.userId} size={28} />
            </div>
            <div className="min-w-0 flex-1">{messageContent}</div>
          </div>
        ) : (
          messageContent
        )}
      </div>
    </div>
  );
}

function chipsOf(reactions?: Record<string, string[]>) {
  return Object.entries(reactions ?? {}) as [Reaction, string[]][];
}
