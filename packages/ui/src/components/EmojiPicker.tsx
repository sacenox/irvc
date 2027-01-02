import { useMemo, useState } from "react";
import { ChevronLeft, X } from "lucide-react";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { cn } from "cn";
import { IconButton, TextInput } from "../ui";
import {
  CustomEmojiGraphic,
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
  onBack,
  backLabel = "back",
  embedded = false,
  className,
}: {
  onPick: (item: EmojiItem) => void;
  onClose: () => void;
  onBack?: () => void;
  backLabel?: string;
  embedded?: boolean;
  className?: string;
}) {
  const { custom, showCustom } = useEmojis();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"all" | EmojiCategory>("all");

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
      className={cn(
        "flex flex-col overflow-hidden",
        embedded
          ? "h-56 max-h-[min(14rem,42dvh)] w-full min-w-0"
          : "h-80 max-h-[min(20rem,var(--available-height,calc(100dvh-5rem)))] w-80 max-w-[calc(100vw-1rem)]",
        className,
      )}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-line p-2">
        {onBack && (
          <IconButton label={backLabel} size="sm" className="size-8 shrink-0" onClick={onBack}>
            <ChevronLeft size={14} />
          </IconButton>
        )}
        <TextInput
          autoFocus
          value={query}
          onValueChange={setQuery}
          onKeyDown={(e) => {
            if (e.key === "Enter" && items.length > 0) {
              e.preventDefault();
              onPick(items[0]);
            } else if (e.key === "Escape" && embedded) {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
          placeholder="search emojis…"
          aria-label="search emojis"
          className="h-8 min-w-0 flex-1 text-base md:text-xs"
        />
        {!embedded && (
          <IconButton
            label="close emoji picker"
            size="sm"
            className="size-8 shrink-0"
            onClick={onClose}
          >
            <X size={14} />
          </IconButton>
        )}
      </div>

      {!query.trim() && (
        <ToggleGroup
          value={[category]}
          deselectable={false}
          aria-label="emoji categories"
          onValueChange={([next]) => {
            if (next) setCategory(next as "all" | EmojiCategory);
          }}
          className="flex shrink-0 flex-wrap gap-1 border-b border-line px-2 py-1.5"
        >
          {categories.map((c) => (
            <Toggle
              key={c.id}
              value={c.id}
              className="shrink-0 rounded px-2 py-0.5 text-xs text-muted transition-colors hover:bg-surface hover:text-fg data-pressed:bg-accent data-pressed:text-accent-fg"
            >
              {c.label}
            </Toggle>
          ))}
        </ToggleGroup>
      )}

      <div
        className={cn(
          "grid min-h-0 flex-1 content-start gap-1 overflow-x-hidden overflow-y-auto p-2",
          embedded ? "grid-cols-6" : "grid-cols-8",
        )}
      >
        {items.length === 0 ? (
          <div
            className={cn(
              "py-6 text-center text-xs text-faint",
              embedded ? "col-span-6" : "col-span-8",
            )}
          >
            no matching emojis
          </div>
        ) : (
          items.map((item) => (
            <button
              key={`${item.kind}:${item.name}`}
              type="button"
              title={`:${item.name}:`}
              aria-label={`:${item.name}:`}
              onClick={() => onPick(item)}
              className="flex h-8 w-full min-w-0 items-center justify-center rounded text-lg transition-colors hover:bg-surface focus:bg-surface"
            >
              {item.kind === "custom" ? (
                <CustomEmojiGraphic url={item.url} size="md" />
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
