import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { cn } from "cn";
import { IconButton, TextInput } from "@/ui";
import {
  searchEmojis,
  standardEmojis,
  useEmojis,
  type EmojiCategory,
  type EmojiItem,
} from "../lib/emoji";

const baseCategories: { id: "all" | EmojiCategory; label: string }[] = [
  { id: "all", label: "all" },
  { id: "custom", label: "custom" },
  { id: "smileys", label: "faces" },
  { id: "gestures", label: "hands" },
  { id: "hearts", label: "hearts" },
  { id: "objects", label: "objects" },
  { id: "nature", label: "nature" },
  { id: "symbols", label: "symbols" },
];

export default function EmojiPicker({
  onPick,
  onClose,
  className,
}: {
  onPick: (item: EmojiItem) => void;
  onClose: () => void;
  className?: string;
}) {
  const { custom, showCustom } = useEmojis();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"all" | EmojiCategory>("all");
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

  const hasCustom = showCustom && custom.length > 0;
  const categories = useMemo(
    () => baseCategories.filter((c) => c.id !== "custom" || hasCustom),
    [hasCustom],
  );

  const items = useMemo<EmojiItem[]>(() => {
    if (query.trim()) {
      return searchEmojis(query, custom, showCustom, 80);
    }
    if (category === "custom") {
      return hasCustom
        ? custom.map((e) => ({ kind: "custom", name: e.name, url: e.url, category: "custom" }))
        : [];
    }
    if (category === "all") {
      const customItems: EmojiItem[] = hasCustom
        ? custom.map((e) => ({ kind: "custom", name: e.name, url: e.url, category: "custom" }))
        : [];
      return [...customItems, ...standardEmojis];
    }
    return standardEmojis.filter((e) => e.category === category);
  }, [query, category, custom, showCustom, hasCustom]);

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="emoji picker"
      className={cn(
        "flex h-80 max-h-[calc(100vh-5rem)] w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-lg border border-line bg-raised shadow-xl",
        className,
      )}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-line p-2">
        <TextInput
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              onClose();
            } else if (e.key === "Enter" && items.length > 0) {
              e.preventDefault();
              onPick(items[0]);
            }
          }}
          placeholder="search emojis…"
          aria-label="search emojis"
          className="h-8 text-xs"
        />
        <IconButton label="close emoji picker" size="sm" className="size-8" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>

      {!query.trim() && (
        <div className="flex shrink-0 flex-wrap gap-1 border-b border-line px-2 py-1.5">
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCategory(c.id)}
              className={cn(
                "shrink-0 rounded px-2 py-0.5 text-[11px] transition-colors",
                category === c.id
                  ? "bg-accent text-accent-fg"
                  : "text-muted hover:bg-surface hover:text-fg",
              )}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-8 content-start gap-1 overflow-y-auto p-2">
        {items.length === 0 ? (
          <div className="col-span-8 py-6 text-center text-xs text-faint">no matching emojis</div>
        ) : (
          items.map((item) => (
            <button
              key={`${item.kind}:${item.name}`}
              type="button"
              title={`:${item.name}:`}
              aria-label={`:${item.name}:`}
              onClick={() => onPick(item)}
              className="flex size-8 items-center justify-center rounded text-lg transition-colors hover:bg-surface focus:bg-surface focus:outline-none"
            >
              {item.kind === "custom" ? (
                <img
                  src={item.url}
                  alt={`:${item.name}:`}
                  loading="lazy"
                  className="size-5 object-contain"
                />
              ) : (
                <span className="leading-none">{item.char}</span>
              )}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
