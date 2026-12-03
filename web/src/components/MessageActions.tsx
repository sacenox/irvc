import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  EyeOff,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Reply,
  SmilePlus,
  Trash2,
  X,
} from "lucide-react";
import { Button, IconButton } from "@/ui";
import type { EmojiItem } from "../lib/emoji";
import type { Message, Reaction } from "../lib/types";
import EmojiPicker from "./EmojiPicker";

const quickReactions: { key: Reaction; label: string }[] = [
  { key: "👍", label: "+1" },
  { key: "👎", label: "-1" },
];

// MessageActions is the contextual popover for the selected message: tap the ⋯
// on any message (or the row) and the actions float beside it, reachable on
// touch screens and by keyboard alike. It is portalled and positioned
// absolutely, so opening it never reflows the message list. Its right edge is
// anchored to the element that was acted on, given by the caller, so the same
// message shown twice (the channel and the pinned sidebar) still opens the
// popover where it was clicked.
export default function MessageActions({
  message,
  anchor,
  own,
  pinned,
  onReact,
  onReply,
  onThread,
  onPin,
  onEdit,
  onDelete,
  onRemovePreview,
  onClose,
}: {
  message: Message;
  anchor: HTMLElement;
  own: boolean;
  pinned: boolean;
  onReact: (reaction: Reaction) => void;
  onReply?: () => void;
  onThread?: () => void;
  onPin: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onRemovePreview: () => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [showPicker, setShowPicker] = useState(false);

  function pickEmojiReaction(item: EmojiItem) {
    onReact(item.kind === "custom" ? `:${item.name}:` : item.char);
    setShowPicker(false);
    onClose();
  }

  // Track the anchor element through list scrolling, resizes and relayouts.
  useLayoutEffect(() => {
    const place = () => {
      // The row can vanish under us (someone else unpinned or deleted it).
      if (!anchor.isConnected) return;
      const r = anchor.getBoundingClientRect();
      const p = panel.current!.getBoundingClientRect();
      let top = r.bottom + 4;
      if (top + p.height > innerHeight - 8) top = Math.max(8, r.top - p.height - 4);
      const left = Math.max(8, Math.min(r.right - p.width, innerWidth - p.width - 8));
      setPos((prev) => (prev?.top === top && prev.left === left ? prev : { top, left }));
    };
    place();
    addEventListener("scroll", place, true);
    addEventListener("resize", place);
    const ro = new ResizeObserver(place);
    ro.observe(panel.current!);
    return () => {
      removeEventListener("scroll", place, true);
      removeEventListener("resize", place);
      ro.disconnect();
    };
  }, [anchor, own]);

  return createPortal(
    <div
      ref={panel}
      role="toolbar"
      aria-label="message actions"
      style={{
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        visibility: pos ? "visible" : "hidden",
      }}
      className="fixed z-40 flex w-max max-w-[calc(100vw-1rem)] flex-col gap-1"
    >
      <div className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-raised p-1.5 shadow-lg">
        {quickReactions.map(({ key, label }) => (
          <IconButton
            key={key}
            label={`react ${label}`}
            size="sm"
            className="size-9"
            onClick={() => onReact(key)}
          >
            <span className="text-base leading-none">{key}</span>
          </IconButton>
        ))}
        <IconButton
          label="more reactions"
          size="sm"
          className="size-9"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setShowPicker((v) => !v)}
        >
          <SmilePlus />
        </IconButton>
        <span className="mx-1 h-6 w-px bg-line" />
        {onReply && (
          <Button size="sm" variant="ghost" onClick={onReply}>
            <Reply /> reply
          </Button>
        )}
        {onThread && (
          <Button size="sm" variant="ghost" onClick={onThread}>
            <MessageSquare /> thread
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onPin}>
          {pinned ? <PinOff /> : <Pin />} {pinned ? "unpin" : "pin"}
        </Button>
        {own && (
          <>
            <span className="mx-1 h-6 w-px bg-line" />
            <Button size="sm" variant="ghost" onClick={onEdit}>
              <Pencil /> edit
            </Button>
            {message.preview?.kind === "card" && (
              <Button size="sm" variant="ghost" onClick={onRemovePreview}>
                <EyeOff /> remove preview
              </Button>
            )}
            <Button size="sm" variant="danger" onClick={onDelete}>
              <Trash2 /> delete
            </Button>
          </>
        )}
        <span className="mx-1 h-6 w-px bg-line" />
        <IconButton label="close message actions" size="sm" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      {showPicker && (
        <EmojiPicker onPick={pickEmojiReaction} onClose={() => setShowPicker(false)} />
      )}
    </div>,
    document.body,
  );
}
