import { useEffect, useRef, type FormEvent } from "react";
import { Search, X } from "lucide-react";
import { cn } from "cn";
import { IconButton, Spinner, TextInput } from "@/ui";
import type { Gif } from "../lib/types";

export interface GifPickerState {
  gifs: Gif[];
  query: string;
  searchedQuery: string;
  loading: boolean;
  error: string | null;
}

function isCoarsePointer() {
  return typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
}

export default function GifPicker({
  state,
  onQueryChange,
  onSearch,
  onPick,
  onClose,
}: {
  state: GifPickerState;
  onQueryChange: (query: string) => void;
  onSearch: (query: string) => void;
  onPick: (g: Gif) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const trimmed = state.query.trim();
    if (trimmed === state.searchedQuery) return;
    const timer = window.setTimeout(() => {
      onSearch(trimmed);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [state.query, state.searchedQuery, onSearch]);

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    e.stopPropagation();
    const trimmed = state.query.trim();
    onSearch(trimmed);
    if (isCoarsePointer()) {
      inputRef.current?.blur();
    }
  }

  return (
    <div className="flex max-h-[min(24rem,var(--available-height,calc(100dvh-5rem)))] w-[min(24rem,calc(100vw-1rem))] flex-col overflow-hidden">
      <form
        onSubmit={handleSubmit}
        className="flex shrink-0 items-center gap-1.5 border-b border-line p-2"
      >
        <TextInput
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={state.query}
          onValueChange={onQueryChange}
          placeholder="search gifs…"
          aria-label="search gifs"
          className="h-8 text-base md:text-xs [&::-webkit-search-cancel-button]:appearance-none"
        />
        <IconButton type="submit" label="search gifs" size="sm" className="size-8 shrink-0">
          {state.loading ? <Spinner className="size-3.5" /> : <Search size={14} />}
        </IconButton>
        <IconButton
          label="close gif picker"
          size="sm"
          className="size-8 shrink-0"
          onClick={onClose}
        >
          <X size={14} />
        </IconButton>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {state.error ? (
          <p role="alert" className="px-1 py-4 text-center text-xs text-danger">
            {state.error}
          </p>
        ) : state.loading && state.gifs.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-faint">
            <Spinner className="size-3.5" />
            <span>loading gifs…</span>
          </div>
        ) : state.gifs.length === 0 ? (
          <p className="px-1 py-6 text-center text-xs text-faint">no results</p>
        ) : (
          <div
            className={cn(
              "grid grid-cols-3 gap-1 transition-opacity",
              state.loading && "opacity-60",
            )}
          >
            {state.gifs.map((g) => (
              <button
                key={g.url}
                type="button"
                onClick={() => onPick(g)}
                className="overflow-hidden rounded-md border border-line transition-colors hover:border-accent/60"
              >
                <img
                  src={g.preview}
                  alt=""
                  loading="lazy"
                  className="h-24 w-full object-cover"
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
