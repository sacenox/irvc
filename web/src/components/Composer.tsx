import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { CornerDownRight, Film, ImagePlus, SendHorizontal, Smile, X } from "lucide-react";
import { cn } from "cn";
import { Button, IconButton } from "@/ui";
import { api, gifs, upload } from "../lib/api";
import { searchEmojis, useEmojis, type EmojiItem } from "../lib/emoji";
import { groupMentions } from "../lib/mentions";
import { userColor } from "../lib/scheme";
import { toast } from "../lib/toast";
import type { Channel, Gif, Message, UserSummary } from "../lib/types";
import EmojiPicker from "./EmojiPicker";

const maxInputHeight = 200;
const maxSuggestions = 8;

export default function Composer({
  channel,
  users,
  replyTo,
  onCancelReply,
  threadRootId,
  placeholder,
  onEditLast,
  onCollapse,
  onTyping,
}: {
  channel: Channel;
  users: UserSummary[];
  replyTo?: Message | null;
  onCancelReply?: () => void;
  threadRootId?: number;
  placeholder?: string;
  onEditLast: () => void;
  onCollapse: () => void;
  onTyping: () => void;
}) {
  const { custom: customEmojis, showCustom, autocomplete: emojiAutocomplete } = useEmojis();
  const [body, setBody] = useState("");
  const [mention, setMention] = useState<{ query: string; start: number; index: number } | null>(
    null,
  );
  const [emojiMenu, setEmojiMenu] = useState<{
    query: string;
    start: number;
    index: number;
  } | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [picker, setPicker] = useState<{ gifs: Gif[]; query: string } | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, maxInputHeight)}px`;
  }, [body]);

  useEffect(() => {
    if (replyTo) textarea.current?.focus();
  }, [replyTo]);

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

  function suggest(query: string) {
    const matching = (names: readonly string[]) =>
      names.filter((name) => name.toLowerCase().startsWith(query.toLowerCase()));
    const names = matching(users.map((u) => u.username)).slice(0, maxSuggestions);
    return [...new Set([...names, ...matching(groupMentions)])];
  }

  function suggestEmojis(query: string) {
    return searchEmojis(query, customEmojis, showCustom, maxSuggestions);
  }

  function detectCompletions(value: string, caret: number) {
    const before = value.slice(0, caret);
    const mentionQuery = /(?:^|\s)@([\w-]*)$/.exec(before)?.[1];
    if (mentionQuery !== undefined && suggest(mentionQuery).length > 0) {
      setMention({ query: mentionQuery, start: caret - mentionQuery.length, index: 0 });
      setEmojiMenu(null);
      return;
    }
    setMention(null);
    if (!emojiAutocomplete) {
      setEmojiMenu(null);
      return;
    }
    const emojiQuery = /(?:^|\s):([a-z0-9_+-]{1,32})$/i.exec(before)?.[1];
    setEmojiMenu(
      emojiQuery !== undefined && suggestEmojis(emojiQuery).length > 0
        ? { query: emojiQuery, start: caret - emojiQuery.length - 1, index: 0 }
        : null,
    );
  }

  function chooseEmoji(item: EmojiItem) {
    const el = textarea.current;
    const token = item.kind === "custom" ? `:${item.name}:` : item.char;
    if (!el || !emojiMenu) {
      insert(token + " ");
      setShowEmojiPicker(false);
      textarea.current?.focus();
      return;
    }
    const caret = el.selectionStart ?? body.length;
    setBody(body.slice(0, emojiMenu.start) + token + " " + body.slice(caret));
    setEmojiMenu(null);
    const pos = emojiMenu.start + token.length + 1;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  }

  function chooseMention(name: string) {
    const el = textarea.current;
    if (!el || !mention) return;
    const caret = el.selectionStart ?? body.length;
    setBody(body.slice(0, mention.start) + name + " " + body.slice(caret));
    setMention(null);
    const pos = mention.start + name.length + 1;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  }

  // media reports whether a file is worth uploading: a raster image or a
  // browser-playable video. The name check catches files the browser gave no
  // type, so the server can refuse them out loud instead of them vanishing.
  const media = (f: File) =>
    f.type.startsWith("image/") ||
    f.type.startsWith("video/") ||
    /\.(png|jpe?g|gif|webp|mp4|webm)$/i.test(f.name);

  async function attach(files: File[]) {
    const failed: string[] = [];
    for (const f of files) {
      if (!media(f)) continue;
      try {
        const { url } = await upload(f);
        insert(`![${f.name}](${url})\n`);
      } catch (e) {
        // a failed upload should not block the rest, but say why
        failed.push(e instanceof Error ? e.message : "could not upload");
      }
    }
    if (failed.length === 1) toast(failed[0]);
    else if (failed.length > 1) toast(`${failed.length} uploads failed: ${failed[0]}`);
  }

  async function openGifs(query: string) {
    try {
      setPicker({ gifs: await gifs(query), query });
    } catch {
      // the picker simply stays closed
    }
  }

  function pickGif(g: Gif) {
    insert(`![gif](${g.url})\n`);
    setPicker(null);
    textarea.current?.focus();
  }

  async function send() {
    const text = body.trim();
    if (!text) return;
    const target = replyTo;
    setBody("");
    setMention(null);
    setEmojiMenu(null);
    setShowEmojiPicker(false);
    if (text === "/collapse") return onCollapse();
    const gif = /^\/gif(?:\s+(.*))?$/.exec(text);
    if (gif) return void openGifs(gif[1]?.trim() ?? "");
    onCancelReply?.();
    try {
      await api(`/channels/${channel.id}/messages`, {
        method: "POST",
        body: JSON.stringify({
          body: text,
          ...(target ? { replyToId: target.id } : {}),
          ...(threadRootId ? { threadRootId } : {}),
        }),
      });
    } catch (e) {
      setBody(text);
      toast(e instanceof Error ? e.message : "could not send message");
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    const matches = mention ? suggest(mention.query) : [];
    if (mention && matches.length > 0) {
      const keys = ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"];
      if (keys.includes(e.key)) {
        e.preventDefault();
        if (e.key === "ArrowDown")
          setMention({ ...mention, index: (mention.index + 1) % matches.length });
        else if (e.key === "ArrowUp")
          setMention({ ...mention, index: (mention.index - 1 + matches.length) % matches.length });
        else if (e.key === "Escape") setMention(null);
        else chooseMention(matches[mention.index]);
        return;
      }
    }
    const emojiMatches = emojiMenu ? suggestEmojis(emojiMenu.query) : [];
    if (emojiMenu && emojiMatches.length > 0) {
      const keys = ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"];
      if (keys.includes(e.key)) {
        e.preventDefault();
        if (e.key === "ArrowDown")
          setEmojiMenu({ ...emojiMenu, index: (emojiMenu.index + 1) % emojiMatches.length });
        else if (e.key === "ArrowUp")
          setEmojiMenu({
            ...emojiMenu,
            index: (emojiMenu.index - 1 + emojiMatches.length) % emojiMatches.length,
          });
        else if (e.key === "Escape") setEmojiMenu(null);
        else chooseEmoji(emojiMatches[emojiMenu.index]);
        return;
      }
    }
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

  // Media pasted anywhere in the composer is uploaded and inlined.
  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...e.clipboardData.files].filter(media);
    if (files.length === 0) return;
    e.preventDefault();
    attach(files);
  }

  // Dropping media anywhere on the page attaches it. The listener is
  // registered once and reads attach through a ref.
  const attachRef = useRef(attach);
  attachRef.current = attach;
  useEffect(() => {
    if (threadRootId) return;
    const files = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const onDragOver = (e: DragEvent) => {
      if (files(e)) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      attachRef.current([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [threadRootId]);

  return (
    <div className="relative shrink-0 px-2 pt-1 pb-2 md:px-3 md:pb-3">
      {picker && (
        <GifPicker
          state={picker}
          onChange={setPicker}
          onSearch={openGifs}
          onPick={pickGif}
          onClose={() => setPicker(null)}
        />
      )}
      {showEmojiPicker && (
        <EmojiPicker
          className="absolute bottom-full left-2 z-40 mb-1 md:left-3"
          onPick={(item) => {
            const token = item.kind === "custom" ? `:${item.name}:` : item.char;
            insert(token + " ");
            setShowEmojiPicker(false);
            textarea.current?.focus();
          }}
          onClose={() => setShowEmojiPicker(false)}
        />
      )}
      {emojiMenu && suggestEmojis(emojiMenu.query).length > 0 && (
        <div className="absolute bottom-full left-2 z-40 mb-1 w-64 overflow-hidden rounded-lg border border-line bg-raised py-1 shadow-xl md:left-3">
          {suggestEmojis(emojiMenu.query).map((item, i) => (
            <button
              key={`${item.kind}:${item.name}`}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => chooseEmoji(item)}
              className={cn(
                "menu-item flex items-center gap-2",
                i === emojiMenu.index && "bg-surface",
              )}
            >
              {item.kind === "custom" ? (
                <span className="inline-flex size-5 shrink-0 items-center justify-center">
                  <img src={item.url} alt={`:${item.name}:`} className="size-4 object-contain" />
                </span>
              ) : (
                <span className="inline-flex size-5 shrink-0 items-center justify-center text-base leading-none">
                  {item.char}
                </span>
              )}
              <span className="truncate">:{item.name}:</span>
            </button>
          ))}
        </div>
      )}
      {mention && suggest(mention.query).length > 0 && (
        <div className="absolute bottom-full left-2 z-40 mb-1 w-56 overflow-hidden rounded-lg border border-line bg-raised py-1 shadow-xl md:left-3">
          {suggest(mention.query).map((name, i) => (
            <button
              key={name}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => chooseMention(name)}
              className={cn("menu-item", i === mention.index && "bg-surface")}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {replyTo && (
        <div className="mb-1 flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1 text-xs">
          <CornerDownRight size={13} className="shrink-0 text-faint" />
          <span className="shrink-0 text-faint">replying to</span>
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
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          send();
        }}
        className="flex items-end gap-1.5 rounded-lg border border-line bg-raised p-1.5 focus-within:border-accent"
      >
        <input
          ref={file}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            attach([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <IconButton
          label="attach media"
          size="sm"
          onClick={() => file.current?.click()}
          className="mb-0.5"
        >
          <ImagePlus />
        </IconButton>
        <IconButton
          label="emoji picker"
          size="sm"
          className="mb-0.5"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            setPicker(null);
            setMention(null);
            setEmojiMenu(null);
            setShowEmojiPicker((v) => !v);
          }}
        >
          <Smile />
        </IconButton>
        <IconButton
          label="gif picker"
          size="sm"
          className="mb-0.5"
          onClick={() => {
            setShowEmojiPicker(false);
            setMention(null);
            setEmojiMenu(null);
            openGifs("");
          }}
        >
          <Film />
        </IconButton>
        <textarea
          ref={textarea}
          rows={1}
          placeholder={
            placeholder ??
            `message ${{ text: "#", voice: "", dm: "@", group: "" }[channel.type]}${channel.name}`
          }
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            if (e.target.value.trim()) onTyping();
            detectCompletions(e.target.value, e.target.selectionStart ?? e.target.value.length);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          className="max-h-[200px] min-h-7 flex-1 resize-none self-center bg-transparent py-1 text-base leading-6 outline-none md:text-sm"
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
      </form>
    </div>
  );
}

function GifPicker({
  state,
  onChange,
  onSearch,
  onPick,
  onClose,
}: {
  state: { gifs: Gif[]; query: string };
  onChange: (state: { gifs: Gif[]; query: string }) => void;
  onSearch: (query: string) => void;
  onPick: (g: Gif) => void;
  onClose: () => void;
}) {
  return (
    <div className="absolute right-2 bottom-full z-40 mb-1 w-[min(24rem,calc(100vw-1rem))] rounded-lg border border-line bg-raised p-2 shadow-xl md:right-3">
      <div className="flex items-center gap-1.5">
        <input
          autoFocus
          value={state.query}
          onChange={(e) => onChange({ ...state, query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onSearch(state.query.trim());
            } else if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder="search gifs"
          className="input input-md"
        />
        <IconButton label="close gif picker" size="sm" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      {state.gifs.length === 0 ? (
        <p className="px-1 py-3 text-sm text-faint">no results</p>
      ) : (
        <div className="mt-1.5 grid max-h-72 grid-cols-3 gap-1 overflow-y-auto">
          {state.gifs.map((g) => (
            <button
              key={g.url}
              type="button"
              onClick={() => onPick(g)}
              className="overflow-hidden rounded-md border border-line transition-colors hover:border-accent/60"
            >
              <img src={g.preview} alt="" loading="lazy" className="h-24 w-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
