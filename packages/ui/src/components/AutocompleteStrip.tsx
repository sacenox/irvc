import { useEffect, useRef } from "react";
import { cn } from "cn";
import { UserAvatar, useAvatars } from "../lib/avatars";
import { CustomEmojiGraphic, type EmojiItem } from "../lib/emoji";

export type AutocompleteOption =
  | {
      id: string;
      kind: "mention";
      label: string;
      insertText: string;
      showAvatar?: boolean;
    }
  | {
      id: string;
      kind: "emoji";
      label: string;
      emoji: EmojiItem;
      insertText: string;
    };

export default function AutocompleteStrip({
  id,
  label,
  options,
  activeIndex,
  onHover,
  onPick,
  className,
  pillClassName,
}: {
  id: string;
  label: string;
  options: AutocompleteOption[];
  activeIndex: number;
  onHover: (index: number) => void;
  onPick: (option: AutocompleteOption) => void;
  className?: string;
  pillClassName?: string;
}) {
  const { enabled: showAvatars } = useAvatars();
  const stripRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const strip = stripRef.current;
    const pill = itemRefs.current[activeIndex];
    if (!strip || !pill) return;
    const sRect = strip.getBoundingClientRect();
    const pRect = pill.getBoundingClientRect();
    const pad = 6;
    if (pRect.left < sRect.left + pad) {
      strip.scrollLeft -= sRect.left + pad - pRect.left;
    } else if (pRect.right > sRect.right - pad) {
      strip.scrollLeft += pRect.right - (sRect.right - pad);
    }
  }, [activeIndex, options]);

  if (options.length === 0) return null;
  itemRefs.current.length = options.length;

  return (
    <div
      ref={stripRef}
      id={id}
      role="listbox"
      aria-label={label}
      aria-orientation="horizontal"
      onMouseDown={(e) => e.preventDefault()}
      onWheel={(e) => {
        const el = stripRef.current;
        if (!el || el.scrollWidth <= el.clientWidth) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          el.scrollLeft += e.deltaY;
        }
      }}
      className={cn(
        "scroll-none relative flex h-9 w-full min-w-0 shrink-0 items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-line bg-surface/60 px-1.5",
        className,
      )}
    >
      {options.map((option, index) => {
        const active = index === activeIndex;
        const optionId = `${id}-opt-${index}`;
        return (
          <button
            key={option.id}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            id={optionId}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={active}
            data-highlighted={active ? "" : undefined}
            title={option.kind === "mention" ? `@${option.label}` : `:${option.label}:`}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onHover(index)}
            onClick={() => onPick(option)}
            className={cn(
              "inline-flex h-7 max-w-[min(14rem,calc(100%-0.5rem))] shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs leading-none whitespace-nowrap transition-colors outline-none select-none",
              active
                ? "border-accent bg-accent text-accent-fg"
                : "border-transparent bg-transparent text-muted hover:bg-raised hover:text-fg",
              pillClassName,
            )}
          >
            {option.kind === "emoji" ? (
              <>
                {option.emoji.kind === "custom" ? (
                  <CustomEmojiGraphic url={option.emoji.url} size="sm" />
                ) : (
                  <span
                    aria-hidden="true"
                    className="inline-flex size-4 shrink-0 items-center justify-center text-sm leading-none"
                  >
                    {option.emoji.char}
                  </span>
                )}
                <span className="min-w-0 truncate font-mono">:{option.label}:</span>
              </>
            ) : (
              <>
                {showAvatars && option.showAvatar && (
                  <UserAvatar username={option.label} size={16} />
                )}
                <span className="flex min-w-0 items-center">
                  <span aria-hidden="true" className="shrink-0 opacity-65">
                    @
                  </span>
                  <bdi className="min-w-0 truncate">{option.label}</bdi>
                </span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
