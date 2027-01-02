import { useEffect, useRef, useState } from "react";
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
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@ui-sdk/react/toolbar";
import { Button, IconButton, Popover, PopoverContent } from "../ui";
import { emojiToken, type EmojiItem } from "../lib/emoji";
import type { Message, Reaction } from "../lib/types";
import EmojiPicker from "./EmojiPicker";

const quickReactions: { key: Reaction; label: string }[] = [
  { key: "👍", label: "+1" },
  { key: "👎", label: "-1" },
];

const pickerDesiredHeight = 320;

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
  const [showPicker, setShowPicker] = useState(false);
  const [pickerSide, setPickerSide] = useState<"top" | "bottom">("bottom");
  const moreReactions = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setShowPicker(false);
  }, [message.id]);

  function openPicker() {
    const rect = anchor.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    setPickerSide(spaceBelow >= pickerDesiredHeight || spaceBelow >= spaceAbove ? "bottom" : "top");
    setShowPicker(true);
  }

  function backToActions() {
    setShowPicker(false);
    requestAnimationFrame(() => {
      moreReactions.current?.focus();
    });
  }

  function pickEmojiReaction(item: EmojiItem) {
    onReact(emojiToken(item));
    setShowPicker(false);
    onClose();
  }

  return (
    <Popover
      open
      modal={false}
      onOpenChange={(next, details) => {
        if (next) return;
        if (details.reason === "escape-key" && showPicker) {
          details.cancel();
          backToActions();
          return;
        }
        if (
          details.reason === "outside-press" &&
          details.event?.target instanceof Node &&
          anchor.contains(details.event.target)
        ) {
          details.cancel();
          return;
        }
        onClose();
      }}
    >
      <PopoverContent
        anchor={anchor}
        side={showPicker ? pickerSide : "bottom"}
        align="end"
        sideOffset={4}
        collisionPadding={8}
        finalFocus={anchor}
        aria-label={showPicker ? "emoji picker" : "message actions"}
        className={showPicker ? "p-0" : "w-max max-w-[calc(100vw-1rem)] p-1.5"}
      >
        {showPicker ? (
          <EmojiPicker
            onPick={pickEmojiReaction}
            onBack={backToActions}
            backLabel="back to message actions"
            onClose={onClose}
          />
        ) : (
          <Toolbar aria-label="message actions" className="flex flex-wrap items-center gap-1">
            {quickReactions.map(({ key, label }) => (
              <ToolbarButton
                key={key}
                render={
                  <IconButton
                    label={`react ${label}`}
                    size="sm"
                    className="size-9"
                    onClick={() => onReact(key)}
                  >
                    <span className="text-base leading-none">{key}</span>
                  </IconButton>
                }
              />
            ))}
            <ToolbarButton
              render={
                <IconButton
                  ref={moreReactions}
                  label="more reactions"
                  size="sm"
                  className="size-9"
                  onClick={openPicker}
                >
                  <SmilePlus />
                </IconButton>
              }
            />
            <ToolbarSeparator className="mx-1 h-6 w-px bg-line" />
            {onReply && (
              <ToolbarButton
                render={
                  <Button size="sm" variant="ghost" onClick={onReply}>
                    <Reply /> reply
                  </Button>
                }
              />
            )}
            {onThread && (
              <ToolbarButton
                render={
                  <Button size="sm" variant="ghost" onClick={onThread}>
                    <MessageSquare /> thread
                  </Button>
                }
              />
            )}
            <ToolbarButton
              render={
                <Button size="sm" variant="ghost" onClick={onPin}>
                  {pinned ? <PinOff /> : <Pin />} {pinned ? "unpin" : "pin"}
                </Button>
              }
            />
            {own && (
              <>
                <ToolbarSeparator className="mx-1 h-6 w-px bg-line" />
                <ToolbarButton
                  render={
                    <Button size="sm" variant="ghost" onClick={onEdit}>
                      <Pencil /> edit
                    </Button>
                  }
                />
                {message.preview?.kind === "card" && (
                  <ToolbarButton
                    render={
                      <Button size="sm" variant="ghost" onClick={onRemovePreview}>
                        <EyeOff /> remove preview
                      </Button>
                    }
                  />
                )}
                <ToolbarButton
                  render={
                    <Button size="sm" variant="danger" onClick={onDelete}>
                      <Trash2 /> delete
                    </Button>
                  }
                />
              </>
            )}
            <ToolbarSeparator className="mx-1 h-6 w-px bg-line" />
            <ToolbarButton
              render={
                <IconButton label="close message actions" size="sm" onClick={onClose}>
                  <X />
                </IconButton>
              }
            />
          </Toolbar>
        )}
      </PopoverContent>
    </Popover>
  );
}
