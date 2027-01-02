import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { CornerDownRight, Film, Paperclip, SendHorizontal, Smile, Upload, X } from "lucide-react";
import { cn } from "cn";
import { Textarea as SdkTextarea } from "@ui-sdk/react/textarea";
import { Button, IconButton, Popover, PopoverContent, PopoverTrigger } from "../ui";
import { UserAvatar, useAvatars } from "../lib/avatars";
import { useDraft, type Drafts } from "../lib/drafts";
import { emojiToken, searchEmojis, useEmojis } from "../lib/emoji";
import { uploadMarkdown } from "../lib/media";
import { groupMentions } from "../lib/mentions";
import { userColor } from "../lib/scheme";
import { useServer } from "../lib/server";
import { toast } from "../lib/toast";
import {
  applyTriggerReplacement,
  findActiveTrigger,
  isDismissedMatch,
  type DismissedTrigger,
  type TriggerRule,
} from "../lib/trigger";
import type { Channel, Gif, Message, UserSummary } from "../lib/types";
import AutocompleteStrip, { type AutocompleteOption } from "./AutocompleteStrip";
import EmojiPicker from "./EmojiPicker";
import GifPicker, { type GifPickerState } from "./GifPicker";

const maxSuggestions = 64;

export default function Composer({
  drafts,
  channel,
  users,
  replyTo,
  onCancelReply,
  threadRootId,
  placeholder,
  onEditLast,
  onCollapse,
  onTyping,
  onBusyChange,
  onSent,
  active = true,
}: {
  drafts: Drafts;
  channel: Channel;
  users: UserSummary[];
  replyTo?: Message | null;
  onCancelReply?: () => void;
  threadRootId?: number;
  placeholder?: string;
  onEditLast: () => void;
  onCollapse: () => void;
  onTyping: () => void;
  onBusyChange?: (busy: boolean) => void;
  onSent?: () => void;
  active?: boolean;
}) {
  const server = useServer();
  const { enabled: showAvatars } = useAvatars();
  const { custom: customEmojis, showCustom, autocomplete: emojiAutocomplete } = useEmojis();
  const [body, setBody] = useDraft(drafts, `${channel.id}:${threadRootId ?? 0}`);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [picker, setPicker] = useState<GifPickerState | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploadState, setUploadState] = useState<{
    filename: string;
    index: number;
    total: number;
    percent: number;
  } | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<DismissedTrigger | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [formEl, setFormEl] = useState<HTMLFormElement | null>(null);
  const listboxId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const gifReq = useRef(0);
  const dragDepth = useRef(0);
  const uploadRun = useRef(0);

  useEffect(() => {
    if (replyTo && active) textarea.current?.focus();
  }, [replyTo, active]);

  useEffect(() => {
    onBusyChange?.(body.trim().length > 0 || uploadState !== null);
  }, [body, uploadState, onBusyChange]);

  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  useEffect(() => {
    if (active) return;
    setShowEmojiPicker(false);
    gifReq.current++;
    setPicker(null);
    setFocused(false);
    setCaret(null);
    setDismissed(null);
    dragDepth.current = 0;
    setDragging(false);
  }, [active]);

  const mentionNames = useMemo(
    () => [...new Set([...users.map((u) => u.username), ...groupMentions])],
    [users],
  );

  const triggerRules = useMemo<TriggerRule[]>(() => {
    const list: TriggerRule[] = [
      {
        char: "@",
        pattern: /[^\s@]/,
        maxLength: 128,
      },
    ];
    if (emojiAutocomplete) {
      list.push({
        char: ":",
        pattern: /[a-z0-9_+-]/i,
        maxLength: 80,
      });
    }
    return list;
  }, [emojiAutocomplete]);

  const rawMatch = useMemo(() => {
    if (!focused || caret === null) return null;
    return findActiveTrigger(body, caret, triggerRules);
  }, [focused, caret, body, triggerRules]);

  useEffect(() => {
    if (!rawMatch && dismissed) {
      setDismissed(null);
    } else if (
      rawMatch &&
      dismissed &&
      (rawMatch.trigger !== dismissed.trigger || rawMatch.start !== dismissed.start)
    ) {
      setDismissed(null);
    }
  }, [rawMatch, dismissed]);

  const activeMatch = useMemo(() => {
    if (!rawMatch || isDismissedMatch(rawMatch, dismissed)) return null;
    return rawMatch;
  }, [rawMatch, dismissed]);

  const suggestions = useMemo<AutocompleteOption[]>(() => {
    if (!activeMatch) return [];
    if (activeMatch.trigger === "@") {
      const q = activeMatch.query.toLowerCase();
      const prefix: string[] = [];
      const contains: string[] = [];
      for (const name of mentionNames) {
        const lower = name.toLowerCase();
        if (lower.startsWith(q)) prefix.push(name);
        else if (q && lower.includes(q)) contains.push(name);
      }
      return [...prefix, ...contains].slice(0, maxSuggestions).map((name) => ({
        id: `mention:${name}`,
        kind: "mention",
        label: name,
        insertText: `@${name}`,
        showAvatar: !groupMentions.some((g) => g === name),
      }));
    }
    if (activeMatch.trigger === ":") {
      const q = activeMatch.query.trim();
      if (!q) return [];
      return searchEmojis(q, customEmojis, showCustom, maxSuggestions).map((item) => ({
        id: `${item.kind}:${item.name}`,
        kind: "emoji",
        label: item.name,
        emoji: item,
        insertText: emojiToken(item),
      }));
    }
    return [];
  }, [activeMatch, mentionNames, customEmojis, showCustom]);

  const stripOpen = activeMatch !== null && suggestions.length > 0;
  const safeIndex = suggestions.length > 0 ? Math.min(activeIndex, suggestions.length - 1) : 0;

  useEffect(() => {
    setActiveIndex(0);
  }, [activeMatch?.trigger, activeMatch?.start, activeMatch?.query]);

  function syncCaretFrom(el: HTMLTextAreaElement) {
    if (el.selectionStart !== el.selectionEnd) {
      setCaret(null);
      return;
    }
    setCaret(el.selectionStart);
  }

  function pickSuggestion(option: AutocompleteOption) {
    if (!activeMatch) return;
    const { value: nextBody, caret: nextCaret } = applyTriggerReplacement(
      body,
      activeMatch,
      option.insertText,
    );
    setBody(nextBody);
    setCaret(nextCaret);
    setDismissed(null);
    setActiveIndex(0);
    const el = textarea.current;
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function insert(text: string) {
    const el = textarea.current;
    if (!el) return setBody((b) => b + text);
    const { selectionStart: start, selectionEnd: end } = el;
    setBody((b) => b.slice(0, start) + text + b.slice(end));
    const pos = start + text.length;
    setCaret(pos);
    setDismissed(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  }

  async function attach(files: File[]) {
    if (files.length === 0) return;
    const run = ++uploadRun.current;
    const failed: string[] = [];
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        setUploadState({ filename: f.name, index: i + 1, total: files.length, percent: 0 });
        try {
          const { url } = await server.upload(f, (percent) => {
            if (uploadRun.current === run) {
              setUploadState({ filename: f.name, index: i + 1, total: files.length, percent });
            }
          });
          insert(`${uploadMarkdown(f.name, url)}\n`);
        } catch (e) {
          failed.push(e instanceof Error ? e.message : "could not upload");
        }
      }
    } finally {
      if (uploadRun.current === run) setUploadState(null);
    }
    if (failed.length === 1) toast(failed[0]);
    else if (failed.length > 1) toast(`${failed.length} uploads failed: ${failed[0]}`);
  }

  const fetchGifs = useCallback(
    async (query: string, resetQuery: boolean) => {
      const req = ++gifReq.current;
      const trimmed = query.trim();
      setPicker((cur) => ({
        gifs: cur && !resetQuery ? cur.gifs : [],
        query: resetQuery || !cur ? query : cur.query,
        searchedQuery: trimmed,
        loading: true,
        error: null,
      }));
      try {
        const found = await server.gifs(trimmed);
        if (gifReq.current === req) {
          setPicker((cur) => (cur ? { ...cur, gifs: found, loading: false, error: null } : null));
        }
      } catch (e) {
        if (gifReq.current === req) {
          const msg = e instanceof Error ? e.message : "could not load gifs";
          setPicker((cur) => (cur ? { ...cur, gifs: [], loading: false, error: msg } : null));
        }
      }
    },
    [server],
  );

  const searchGifs = useCallback((query: string) => void fetchGifs(query, false), [fetchGifs]);

  const updateGifQuery = useCallback((query: string) => {
    setPicker((cur) => (cur ? { ...cur, query } : null));
  }, []);

  function openGifs(query: string) {
    void fetchGifs(query, true);
  }

  function closeGifs() {
    gifReq.current++;
    setPicker(null);
  }

  function pickGif(g: Gif) {
    insert(`![gif](${g.url})\n`);
    closeGifs();
    textarea.current?.focus();
  }

  async function send() {
    const text = body.trim();
    if (!text) return;
    const target = replyTo;
    setBody("");
    setCaret(0);
    setDismissed(null);
    setShowEmojiPicker(false);
    if (text === "/collapse") return onCollapse();
    const gif = /^\/gif(?:\s+(.*))?$/.exec(text);
    if (gif) return void openGifs(gif[1]?.trim() ?? "");
    onCancelReply?.();
    try {
      await server.api(`/channels/${channel.id}/messages`, {
        method: "POST",
        body: JSON.stringify({
          body: text,
          ...(target ? { replyToId: target.id } : {}),
          ...(threadRootId ? { threadRootId } : {}),
        }),
      });
      onSent?.();
    } catch (e) {
      setBody(text);
      toast(e instanceof Error ? e.message : "could not send message");
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (stripOpen && activeMatch) {
      if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setActiveIndex((idx) =>
          e.shiftKey
            ? (idx - 1 + suggestions.length) % suggestions.length
            : (idx + 1) % suggestions.length,
        );
        return;
      }
      if (e.key === "ArrowDown" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setActiveIndex((idx) => (idx + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setActiveIndex((idx) => (idx - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const chosen = suggestions[safeIndex];
        if (chosen) pickSuggestion(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissed({ trigger: activeMatch.trigger, start: activeMatch.start });
        return;
      }
    }
    if (e.key === "Escape" && replyTo) {
      e.preventDefault();
      onCancelReply?.();
    } else if (e.key === "ArrowUp" && !body) {
      e.preventDefault();
      onEditLast();
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  function onBlur(e: FocusEvent<HTMLTextAreaElement>) {
    const next = e.relatedTarget;
    if (next instanceof Node && formRef.current?.contains(next)) return;
    setFocused(false);
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...e.clipboardData.files];
    if (files.length === 0) return;
    e.preventDefault();
    attach(files);
  }

  const attachRef = useRef(attach);
  attachRef.current = attach;
  useEffect(() => {
    if (!active) return;
    const hasFiles = (e: DragEvent) => {
      const dt = e.dataTransfer;
      if (!dt) return false;
      if (dt.types && Array.from(dt.types).includes("Files")) return true;
      return dt.files.length > 0;
    };
    const inThread = (target: EventTarget | null) =>
      target instanceof Element && target.closest('aside[aria-label="thread"]') !== null;
    const reset = () => {
      dragDepth.current = 0;
      setDragging(false);
    };

    if (threadRootId) {
      const scope = rootRef.current?.closest('aside[aria-label="thread"]') ?? rootRef.current;
      if (!scope) return;
      const onDragEnter = (e: Event) => {
        const ev = e as DragEvent;
        if (!hasFiles(ev)) return;
        ev.preventDefault();
        dragDepth.current++;
        setDragging(true);
      };
      const onDragOver = (e: Event) => {
        const ev = e as DragEvent;
        if (!hasFiles(ev)) return;
        ev.preventDefault();
        if (dragDepth.current === 0) {
          dragDepth.current = 1;
          setDragging(true);
        }
      };
      const onDragLeave = (e: Event) => {
        const ev = e as DragEvent;
        if (!hasFiles(ev)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      };
      const onDrop = (e: Event) => {
        const ev = e as DragEvent;
        if (!hasFiles(ev)) return;
        ev.preventDefault();
        reset();
        attachRef.current([...(ev.dataTransfer?.files ?? [])]);
      };
      scope.addEventListener("dragenter", onDragEnter);
      scope.addEventListener("dragover", onDragOver);
      scope.addEventListener("dragleave", onDragLeave);
      scope.addEventListener("drop", onDrop);
      window.addEventListener("dragend", reset);
      window.addEventListener("blur", reset);
      return () => {
        reset();
        scope.removeEventListener("dragenter", onDragEnter);
        scope.removeEventListener("dragover", onDragOver);
        scope.removeEventListener("dragleave", onDragLeave);
        scope.removeEventListener("drop", onDrop);
        window.removeEventListener("dragend", reset);
        window.removeEventListener("blur", reset);
      };
    }

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (inThread(e.target)) {
        reset();
        return;
      }
      e.preventDefault();
      dragDepth.current++;
      setDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (inThread(e.target)) {
        reset();
        return;
      }
      e.preventDefault();
      if (dragDepth.current === 0) {
        dragDepth.current = 1;
        setDragging(true);
      }
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e) || inThread(e.target)) return;
      if (e.relatedTarget === null) {
        reset();
        return;
      }
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      reset();
      if (inThread(e.target)) return;
      e.preventDefault();
      attachRef.current([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragend", reset);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", reset);
      window.removeEventListener("blur", reset);
    };
  }, [threadRootId, active]);

  const inputPlaceholder =
    placeholder ??
    `message ${{ text: "#", voice: "", dm: "@", group: "" }[channel.type]}${channel.name}`;

  return (
    <div
      ref={rootRef}
      className="relative shrink-0 px-2 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:px-3 md:pb-3"
    >
      {replyTo && (
        <div className="mb-1 flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1 text-xs">
          <CornerDownRight size={13} className="shrink-0 text-faint" />
          <span className="shrink-0 text-faint">replying to</span>
          {showAvatars && (
            <UserAvatar username={replyTo.username} userId={replyTo.userId} size={16} />
          )}
          <span
            className="shrink-0 font-medium text-accent"
            style={{ color: userColor(replyTo.username, "var(--accent)") }}
          >
            {replyTo.username}
          </span>
          <span className="min-w-0 flex-1 truncate text-muted">
            {replyTo.body.replace(/\s+/g, " ")}
          </span>
          <IconButton
            label="cancel reply"
            size="sm"
            className="size-6 shrink-0"
            onClick={onCancelReply}
          >
            <X size={13} />
          </IconButton>
        </div>
      )}
      {uploadState && (
        <div
          role="status"
          aria-live="polite"
          className="mb-1 rounded-md border border-line bg-raised px-2.5 py-1.5 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-muted">
              uploading {uploadState.filename}
              {uploadState.total > 1 ? ` (${uploadState.index}/${uploadState.total})` : ""}
            </span>
            <span className="shrink-0 font-mono tabular-nums text-faint">
              {uploadState.percent}%
            </span>
          </div>
          <div
            role="progressbar"
            aria-label="upload progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={uploadState.percent}
            className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface"
          >
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-75"
              style={{ width: `${uploadState.percent}%` }}
            />
          </div>
        </div>
      )}
      <form
        ref={(el) => {
          formRef.current = el;
          setFormEl(el);
        }}
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          send();
        }}
        className={cn(
          "relative flex flex-col overflow-hidden rounded-lg border transition-colors focus-within:border-accent",
          dragging ? "border-dashed border-accent bg-accent/5" : "border-line bg-raised",
        )}
      >
        {dragging && (
          <div
            role="status"
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium text-accent"
          >
            <Upload size={14} aria-hidden="true" />
            <span>drop to upload</span>
          </div>
        )}
        {stripOpen && (
          <AutocompleteStrip
            id={listboxId}
            label={activeMatch?.trigger === "@" ? "mention suggestions" : "emoji suggestions"}
            options={suggestions}
            activeIndex={safeIndex}
            onHover={setActiveIndex}
            onPick={pickSuggestion}
          />
        )}
        <div className={cn("flex w-full flex-col", dragging && "opacity-15")}>
          <SdkTextarea
            ref={textarea}
            autoResize
            rows={1}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={stripOpen}
            aria-controls={stripOpen ? listboxId : undefined}
            aria-activedescendant={stripOpen ? `${listboxId}-opt-${safeIndex}` : undefined}
            aria-label={inputPlaceholder}
            placeholder={inputPlaceholder}
            value={body}
            onFocus={(e) => {
              setFocused(true);
              syncCaretFrom(e.currentTarget);
            }}
            onBlur={onBlur}
            onClick={(e) => syncCaretFrom(e.currentTarget)}
            onKeyUp={(e) => syncCaretFrom(e.currentTarget)}
            onChange={(e) => {
              if (document.activeElement === e.currentTarget) setFocused(true);
              setBody(e.target.value);
              syncCaretFrom(e.currentTarget);
              if (e.target.value.trim()) onTyping();
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            className="composer-input max-h-[200px] min-h-6 w-full resize-none bg-transparent px-3 pt-2 pb-1 text-base leading-6 outline-none md:text-sm"
          />
          <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5 pb-1.5">
            <div className="flex items-center gap-0.5">
              <input
                ref={file}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  attach([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
              <IconButton
                label="attach file"
                size="sm"
                onClick={() => file.current?.click()}
                className="size-8 md:size-7"
              >
                <Paperclip />
              </IconButton>
              <Popover
                open={showEmojiPicker}
                onOpenChange={(next) => {
                  setShowEmojiPicker(next);
                  if (next) {
                    closeGifs();
                    setFocused(false);
                  }
                }}
              >
                <PopoverTrigger
                  render={
                    <IconButton
                      label="emoji picker"
                      variant={showEmojiPicker ? "secondary" : "ghost"}
                      size="sm"
                      className="size-8 md:size-7"
                    >
                      <Smile />
                    </IconButton>
                  }
                />
                <PopoverContent
                  anchor={formEl ?? undefined}
                  side="top"
                  align="start"
                  sideOffset={8}
                  aria-label="emoji picker"
                  className="p-0"
                >
                  <EmojiPicker
                    onPick={(item) => {
                      const token = emojiToken(item);
                      insert(token + " ");
                      setShowEmojiPicker(false);
                    }}
                    onClose={() => setShowEmojiPicker(false)}
                  />
                </PopoverContent>
              </Popover>
              <Popover
                modal="trap-focus"
                container={typeof document === "undefined" ? undefined : document.body}
                open={picker !== null}
                onOpenChange={(next) => {
                  if (next) {
                    setShowEmojiPicker(false);
                    setFocused(false);
                    openGifs("");
                  } else {
                    closeGifs();
                  }
                }}
              >
                <PopoverTrigger
                  render={
                    <IconButton
                      label="gif picker"
                      variant={picker !== null ? "secondary" : "ghost"}
                      size="sm"
                      className="size-8 md:size-7"
                    >
                      <Film />
                    </IconButton>
                  }
                />
                <PopoverContent
                  anchor={formEl ?? undefined}
                  side="top"
                  align="start"
                  sideOffset={8}
                  aria-label="gif picker"
                  className="p-0"
                >
                  {picker && (
                    <GifPicker
                      state={picker}
                      onQueryChange={updateGifQuery}
                      onSearch={searchGifs}
                      onPick={pickGif}
                      onClose={closeGifs}
                    />
                  )}
                </PopoverContent>
              </Popover>
            </div>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              className="h-8 px-2.5 md:h-7 md:px-2.5"
              disabled={!body.trim()}
              aria-label="send message"
            >
              <SendHorizontal />
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
