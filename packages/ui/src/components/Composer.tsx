import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { CornerDownRight, Film, Paperclip, SendHorizontal, Smile, Upload, X } from "lucide-react";
import { cn } from "cn";
import { Textarea as SdkTextarea } from "@ui-sdk/react/textarea";
import {
  TriggerMenu,
  TriggerMenuContent,
  TriggerMenuInput,
  TriggerMenuItem,
  TriggerMenuList,
  TriggerMenuStatus,
  createTriggerMenuController,
  type TriggerDefinition,
  type TriggerMenuDataItem,
} from "@ui-sdk/react/trigger-menu";
import { Button, IconButton, Popover, PopoverContent, PopoverTrigger } from "../ui";
import { UserAvatar, useAvatars } from "../lib/avatars";
import { useDraft, type Drafts } from "../lib/drafts";
import { standardEmojis, useEmojis, type EmojiItem } from "../lib/emoji";
import { uploadMarkdown } from "../lib/media";
import { groupMentions } from "../lib/mentions";
import { userColor } from "../lib/scheme";
import { useServer } from "../lib/server";
import { toast } from "../lib/toast";
import type { Channel, Gif, Message, UserSummary } from "../lib/types";
import EmojiPicker from "./EmojiPicker";
import GifPicker, { type GifPickerState } from "./GifPicker";

const maxSuggestions = 8;

type TriggerItem = TriggerMenuDataItem<string>;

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
  const [triggerMenu] = useState(() => createTriggerMenuController());
  const rootRef = useRef<HTMLDivElement>(null);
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
    triggerMenu.close();
    dragDepth.current = 0;
    setDragging(false);
  }, [active, triggerMenu]);

  const emojiByKey = useMemo(() => {
    const map = new Map<string, EmojiItem>();
    if (showCustom) {
      for (const e of customEmojis) {
        map.set(`custom:${e.name}`, {
          kind: "custom",
          name: e.name,
          url: e.url,
          category: "custom",
        });
      }
    }
    for (const e of standardEmojis) {
      map.set(`unicode:${e.name}`, e);
    }
    return map;
  }, [customEmojis, showCustom]);

  const mentionItems = useMemo<TriggerItem[]>(
    () =>
      [...new Set([...users.map((u) => u.username), ...groupMentions])].map((name) => ({
        value: name,
        label: name,
      })),
    [users],
  );

  const emojiItems = useMemo<TriggerItem[]>(
    () =>
      [...emojiByKey.entries()].map(([key, item]) => ({
        value: key,
        label: item.name,
        keywords: item.kind === "unicode" ? item.aliases : undefined,
      })),
    [emojiByKey],
  );

  const triggers = useMemo<TriggerDefinition<string>[]>(() => {
    const list: TriggerDefinition<string>[] = [
      {
        char: "@",
        pattern: /[\w-]/,
        filter: false,
        insert: (item) => `@${item.label} `,
      },
    ];

    if (emojiAutocomplete) {
      list.push({
        char: ":",
        pattern: /[a-z0-9_+-]/i,
        maxLength: 32,
        filter: false,
        insert: (item) => {
          const found = emojiByKey.get(item.value);
          if (!found) return `:${item.label}: `;
          return found.kind === "custom" ? `:${found.name}: ` : `${found.char} `;
        },
      });
    }

    return list;
  }, [emojiAutocomplete, emojiByKey]);

  function suggestionsFor(trigger: string | null, query: string): TriggerItem[] {
    if (trigger === "@") {
      const q = query.toLowerCase();
      return mentionItems
        .filter((item) => item.label.toLowerCase().startsWith(q))
        .slice(0, maxSuggestions);
    }
    if (trigger === ":") {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const prefix: TriggerItem[] = [];
      const contains: TriggerItem[] = [];
      for (const item of emojiItems) {
        const names = [item.label, ...(item.keywords ?? [])];
        if (names.some((n) => n.toLowerCase().startsWith(q))) prefix.push(item);
        else if (names.some((n) => n.toLowerCase().includes(q))) contains.push(item);
      }
      return [...prefix, ...contains].slice(0, maxSuggestions);
    }
    return [];
  }

  function insert(text: string) {
    const el = textarea.current;
    if (!el) return setBody((b) => b + text);
    const { selectionStart: start, selectionEnd: end } = el;
    setBody((b) => b.slice(0, start) + text + b.slice(end));
    const pos = start + text.length;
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
    triggerMenu.close();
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
    if (triggerMenu.isOpen()) return;
    if (e.key === "Escape" && replyTo) {
      e.preventDefault();
      onCancelReply?.();
    } else if (e.key === "ArrowUp" && !body) {
      e.preventDefault();
      onEditLast();
    } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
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
      <TriggerMenu controller={triggerMenu} triggers={triggers} autoHighlight loop>
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            send();
          }}
          className={cn(
            "relative flex items-end gap-1.5 rounded-lg border p-1.5 transition-colors focus-within:border-accent",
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
          <div className={cn("flex w-full items-end gap-1.5", dragging && "opacity-15")}>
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
              className="mb-0.5"
            >
              <Paperclip />
            </IconButton>
            <Popover open={showEmojiPicker} onOpenChange={setShowEmojiPicker}>
              <PopoverTrigger
                render={
                  <IconButton label="emoji picker" size="sm" className="mb-0.5">
                    <Smile />
                  </IconButton>
                }
              />
              <PopoverContent
                side="top"
                align="start"
                sideOffset={8}
                aria-label="emoji picker"
                className="p-0"
              >
                <EmojiPicker
                  onPick={(item) => {
                    const token = item.kind === "custom" ? `:${item.name}:` : item.char;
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
                  openGifs("");
                } else {
                  closeGifs();
                }
              }}
            >
              <PopoverTrigger
                render={
                  <IconButton label="gif picker" size="sm" className="mb-0.5">
                    <Film />
                  </IconButton>
                }
              />
              <PopoverContent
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
            <TriggerMenuInput
              render={
                <SdkTextarea
                  ref={textarea}
                  autoResize
                  rows={1}
                  aria-label={inputPlaceholder}
                  placeholder={inputPlaceholder}
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value);
                    if (e.target.value.trim()) onTyping();
                  }}
                  onKeyDown={onKeyDown}
                  onPaste={onPaste}
                  className="max-h-[200px] min-h-7 flex-1 resize-none self-center bg-transparent py-1 text-base leading-6 outline-none md:text-sm"
                />
              }
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              className="mb-0.5"
              disabled={!body.trim()}
              aria-label="send message"
            >
              <SendHorizontal />
            </Button>
          </div>
        </form>
        <div className="sr-only">
          <TriggerMenuStatus />
        </div>
        <TriggerMenuContent
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="menu w-64"
        >
          <TriggerMenuList>
            {(state) =>
              suggestionsFor(state.trigger, state.query).map((item) => {
                const emoji = state.trigger === ":" ? emojiByKey.get(item.value) : undefined;
                return (
                  <TriggerMenuItem
                    key={item.value}
                    value={item.value}
                    label={item.label}
                    className="menu-item"
                  >
                    {emoji ? (
                      <>
                        {emoji.kind === "custom" ? (
                          <span className="inline-flex size-5 shrink-0 items-center justify-center">
                            <img
                              src={server.mediaUrl(emoji.url)}
                              alt={`:${emoji.name}:`}
                              className="size-4 object-contain"
                            />
                          </span>
                        ) : (
                          <span className="inline-flex size-5 shrink-0 items-center justify-center text-base leading-none">
                            {emoji.char}
                          </span>
                        )}
                        <span className="truncate font-mono text-xs">:{emoji.name}:</span>
                      </>
                    ) : (
                      <>
                        {showAvatars &&
                          state.trigger === "@" &&
                          !groupMentions.some((g) => g === item.value) && (
                            <UserAvatar username={item.label} size={16} />
                          )}
                        <span className="truncate">{item.label}</span>
                      </>
                    )}
                  </TriggerMenuItem>
                );
              })
            }
          </TriggerMenuList>
        </TriggerMenuContent>
      </TriggerMenu>
    </div>
  );
}
