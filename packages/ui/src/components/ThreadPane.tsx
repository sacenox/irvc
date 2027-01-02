import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { ArrowLeft, Maximize2, MessageSquare, Minimize2, X } from "lucide-react";
import { cn } from "cn";
import { IconButton } from "../ui";
import { UserAvatar, useAvatars } from "../lib/avatars";
import { userColor } from "../lib/scheme";
import {
  clampThreadWidth,
  DEFAULT_THREAD_WIDTH,
  MAX_THREAD_WIDTH,
  MIN_THREAD_WIDTH,
} from "../lib/threads";
import { Time } from "../lib/time";
import type { Channel, GroupMention, Message, Reaction, UserSummary } from "../lib/types";
import type { Drafts } from "../lib/drafts";
import Composer from "./Composer";
import Markdown from "./Markdown";
import MessageList, { type JumpTarget } from "./MessageList";

export function ThreadResizeHandle({
  width,
  onWidthChange,
  onWidthCommit,
}: {
  width: number;
  onWidthChange: (width: number) => void;
  onWidthCommit: (width: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    containerWidth: number;
    latestWidth: number;
  } | null>(null);

  useEffect(
    () => () => {
      if (dragRef.current) {
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    },
    [],
  );

  function containerWidthOf(el: HTMLElement): number {
    return el.parentElement?.parentElement?.getBoundingClientRect().width ?? 0;
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const aside = e.currentTarget.parentElement;
    const startWidth = aside ? aside.getBoundingClientRect().width : width;
    const containerWidth = containerWidthOf(e.currentTarget);
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startWidth,
      containerWidth,
      latestWidth: clampThreadWidth(startWidth, containerWidth),
    };
    setDragging(true);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const next = clampThreadWidth(d.startWidth + (d.startX - e.clientX), d.containerWidth);
    d.latestWidth = next;
    onWidthChange(next);
  }

  function finishDrag(e: PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    onWidthCommit(d.latestWidth);
  }

  function stepWidth(el: HTMLElement, target: number) {
    const next = clampThreadWidth(target, containerWidthOf(el));
    onWidthChange(next);
    onWidthCommit(next);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const current = clampThreadWidth(width, containerWidthOf(e.currentTarget));
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      stepWidth(e.currentTarget, current + 24);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      stepWidth(e.currentTarget, current - 24);
    } else if (e.key === "Home") {
      e.preventDefault();
      stepWidth(e.currentTarget, DEFAULT_THREAD_WIDTH);
    }
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="resize thread panel"
      aria-valuemin={MIN_THREAD_WIDTH}
      aria-valuemax={MAX_THREAD_WIDTH}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
      onKeyDown={onKeyDown}
      onDoubleClick={(e) => stepWidth(e.currentTarget, DEFAULT_THREAD_WIDTH)}
      className="group absolute inset-y-0 -left-1 z-20 hidden w-2 cursor-col-resize touch-none select-none outline-none lg:flex lg:justify-center"
    >
      <span
        className={cn(
          "h-full w-0.5 transition-colors",
          dragging
            ? "bg-accent"
            : "bg-transparent group-hover:bg-accent/60 group-focus-visible:w-1 group-focus-visible:bg-accent",
        )}
      />
    </div>
  );
}

export default function ThreadPane({
  drafts,
  channel,
  root,
  replies,
  users,
  username,
  mutedMentions,
  collapsed,
  previewCollapsed,
  hidePreviews,
  editing,
  replyTo,
  activeId,
  highlightedId,
  jumpTarget,
  fullView,
  width,
  onWidthChange,
  onWidthCommit,
  onToggleFullView,
  onBack,
  backLabel,
  onSelect,
  onReact,
  onJumpTo,
  onCancelReply,
  onToggleImages,
  onTogglePreview,
  onEditBody,
  onCancelEdit,
  onSaveEdit,
  onEditLast,
  onCollapse,
  onTyping,
  onBusyChange,
  onStickChange,
  onClose,
  active = true,
}: {
  drafts: Drafts;
  channel: Channel;
  root: Message;
  replies: Message[];
  users: UserSummary[];
  username: string;
  mutedMentions: GroupMention[];
  collapsed: Set<number>;
  previewCollapsed: (id: number) => boolean;
  hidePreviews: boolean;
  editing: { id: number; body: string } | null;
  replyTo: Message | null;
  activeId: number | null;
  highlightedId: number | null;
  jumpTarget?: JumpTarget | null;
  fullView: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onWidthCommit: (width: number) => void;
  onToggleFullView: () => void;
  onBack?: () => void;
  backLabel?: string;
  onSelect: (msg: Message, anchor: HTMLElement) => void;
  onReact?: (msg: Message, reaction: Reaction) => void;
  onJumpTo: (id: number) => void;
  onCancelReply: () => void;
  onToggleImages: (id: number) => void;
  onTogglePreview: (id: number) => void;
  onEditBody: (body: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onEditLast: () => void;
  onCollapse: () => void;
  onTyping: () => void;
  onBusyChange?: (busy: boolean) => void;
  onStickChange?: (atBottom: boolean) => void;
  onClose: () => void;
  active?: boolean;
}) {
  const { enabled: showAvatars } = useAvatars();
  return (
    <aside
      aria-label="thread"
      data-thread-mode={fullView ? "full" : "side"}
      style={!fullView ? ({ "--thread-width": `${width}px` } as CSSProperties) : undefined}
      className={cn(
        "relative flex min-w-0 flex-col",
        fullView
          ? "flex-1 bg-bg"
          : "w-full shrink-0 border-l border-line bg-surface max-lg:absolute max-lg:inset-0 max-lg:z-20 max-lg:shadow-xl lg:relative lg:w-[var(--thread-width)] lg:min-w-[280px] lg:max-w-[calc(100%-320px)]",
      )}
    >
      {!fullView && (
        <ThreadResizeHandle
          width={width}
          onWidthChange={onWidthChange}
          onWidthCommit={onWidthCommit}
        />
      )}

      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line px-2 md:px-3">
        {onBack && (
          <IconButton label={backLabel ?? "back to threads"} size="sm" onClick={onBack}>
            <ArrowLeft />
          </IconButton>
        )}
        <MessageSquare size={16} className="shrink-0 text-faint" />
        <span className="truncate text-sm font-medium">thread</span>
        <span className="shrink-0 text-xs tabular-nums text-faint">
          {replies.length} {replies.length === 1 ? "reply" : "replies"}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <IconButton
            label={fullView ? "dock thread to side panel" : "expand thread to full view"}
            size="sm"
            className="max-lg:hidden"
            onClick={onToggleFullView}
          >
            {fullView ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
          <IconButton label="close thread" size="sm" onClick={onClose}>
            <X />
          </IconButton>
        </div>
      </div>

      <div
        data-msg-id={root.id}
        className={cn(
          "max-h-[40%] shrink-0 overflow-y-auto border-b border-line px-3 py-2.5 transition-colors md:px-4",
          highlightedId === root.id && "bg-raised",
        )}
      >
        {showAvatars ? (
          <div className="flex items-start gap-[10px]">
            <div className="w-[28px] shrink-0 pt-0.5">
              <UserAvatar username={root.username} userId={root.userId} size={28} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span
                  className="text-sm font-semibold text-accent"
                  style={{ color: userColor(root.username, "var(--accent)") }}
                >
                  {root.username}
                </span>
                <Time ts={root.createdAt} className="text-[0.7rem] text-faint" />
                {!!root.editedAt && <span className="text-[0.7rem] text-faint">(edited)</span>}
              </div>
              <div className="md pt-0.5">
                <Markdown
                  text={root.body}
                  collapsed={collapsed.has(root.id)}
                  onToggle={() => onToggleImages(root.id)}
                />
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-baseline gap-2">
              <span
                className="text-sm font-semibold text-accent"
                style={{ color: userColor(root.username, "var(--accent)") }}
              >
                {root.username}
              </span>
              <Time ts={root.createdAt} className="text-[0.7rem] text-faint" />
              {!!root.editedAt && <span className="text-[0.7rem] text-faint">(edited)</span>}
            </div>
            <div className="md pt-0.5">
              <Markdown
                text={root.body}
                collapsed={collapsed.has(root.id)}
                onToggle={() => onToggleImages(root.id)}
              />
            </div>
          </>
        )}
      </div>

      {replies.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-4 text-xs text-faint">
          no replies yet
        </div>
      ) : (
        <MessageList
          key={`thread-${root.id}`}
          onStickChange={onStickChange}
          messages={replies}
          hasMore={false}
          loadingOlder={false}
          username={username}
          mutedMentions={mutedMentions}
          collapsed={collapsed}
          previewCollapsed={previewCollapsed}
          hidePreviews={hidePreviews}
          editing={editing}
          activeId={activeId}
          highlightedId={highlightedId}
          jumpTarget={jumpTarget}
          onSelect={onSelect}
          onReact={onReact}
          onJumpTo={onJumpTo}
          onLoadOlder={() => {}}
          onToggleImages={onToggleImages}
          onTogglePreview={onTogglePreview}
          onEditBody={onEditBody}
          onCancelEdit={onCancelEdit}
          onSaveEdit={onSaveEdit}
        />
      )}

      <Composer
        key={root.id}
        drafts={drafts}
        channel={channel}
        users={users}
        replyTo={replyTo}
        onCancelReply={onCancelReply}
        threadRootId={root.id}
        placeholder="reply in thread"
        onEditLast={onEditLast}
        onCollapse={onCollapse}
        onTyping={onTyping}
        onBusyChange={onBusyChange}
        active={active}
      />
    </aside>
  );
}
