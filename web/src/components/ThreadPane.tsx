import { MessageSquare, X } from "lucide-react";
import { cn } from "cn";
import { IconButton } from "@/ui";
import { userColor } from "../lib/scheme";
import { Time } from "../lib/time";
import type { Channel, GroupMention, Message, Reaction, UserSummary } from "../lib/types";
import Composer from "./Composer";
import Markdown from "./Markdown";
import MessageList, { type JumpTarget } from "./MessageList";

export default function ThreadPane({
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
  onSelect,
  onReact,
  onJumpTo,
  onCancelReply,
  onToggleImages,
  onTogglePreview,
  onRemovePreview,
  onEditBody,
  onCancelEdit,
  onSaveEdit,
  onEditLast,
  onCollapse,
  onTyping,
  onBusyChange,
  onClose,
}: {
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
  onSelect: (msg: Message, anchor: HTMLElement) => void;
  onReact?: (msg: Message, reaction: Reaction) => void;
  onJumpTo: (id: number) => void;
  onCancelReply: () => void;
  onToggleImages: (id: number) => void;
  onTogglePreview: (id: number) => void;
  onRemovePreview: (msg: Message) => void;
  onEditBody: (body: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onEditLast: () => void;
  onCollapse: () => void;
  onTyping: () => void;
  onBusyChange?: (busy: boolean) => void;
  onClose: () => void;
}) {
  return (
    <aside
      aria-label="thread"
      className="flex w-80 shrink-0 flex-col border-l border-line bg-surface md:w-96 max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-30 max-md:w-full max-md:shadow-xl"
    >
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line px-2 md:px-3">
        <MessageSquare size={16} className="text-faint" />
        <span className="truncate text-sm font-medium">thread</span>
        <span className="text-xs tabular-nums text-faint">
          {replies.length} {replies.length === 1 ? "reply" : "replies"}
        </span>
        <IconButton label="close thread" size="sm" className="ml-auto" onClick={onClose}>
          <X />
        </IconButton>
      </div>

      <div
        data-msg-id={root.id}
        className={cn(
          "max-h-[40%] shrink-0 overflow-y-auto border-b border-line px-3 py-2.5 transition-colors md:px-4",
          highlightedId === root.id && "bg-raised",
        )}
      >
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

      {replies.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-4 text-xs text-faint">
          no replies yet
        </div>
      ) : (
        <MessageList
          key={`thread-${root.id}`}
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
          onRemovePreview={onRemovePreview}
          onEditBody={onEditBody}
          onCancelEdit={onCancelEdit}
          onSaveEdit={onSaveEdit}
        />
      )}

      <Composer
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
      />
    </aside>
  );
}
