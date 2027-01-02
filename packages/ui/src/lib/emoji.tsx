import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { cn } from "cn";
import { useServer } from "./server";
import type { CustomEmoji } from "./types";

export type EmojiCategory =
  | "custom"
  | "smileys"
  | "gestures"
  | "hearts"
  | "objects"
  | "nature"
  | "symbols";

export interface UnicodeEmoji {
  kind: "unicode";
  name: string;
  char: string;
  category: Exclude<EmojiCategory, "custom">;
  aliases?: string[];
}

export interface CustomEmojiItem {
  kind: "custom";
  name: string;
  url: string;
  category: "custom";
}

export type EmojiItem = UnicodeEmoji | CustomEmojiItem;

const rawStandard: [string, string, Exclude<EmojiCategory, "custom">, string[]?][] = [
  ["grinning", "😀", "smileys"],
  ["smiley", "😃", "smileys"],
  ["smile", "😄", "smileys"],
  ["grin", "😁", "smileys"],
  ["laughing", "😆", "smileys", ["satisfied"]],
  ["sweat_smile", "😅", "smileys"],
  ["rofl", "🤣", "smileys"],
  ["joy", "😂", "smileys", ["lol"]],
  ["slightly_smiling", "🙂", "smileys"],
  ["upside_down", "🙃", "smileys"],
  ["wink", "😉", "smileys"],
  ["blush", "😊", "smileys"],
  ["innocent", "😇", "smileys"],
  ["heart_eyes", "😍", "smileys"],
  ["star_struck", "🤩", "smileys"],
  ["kissing_heart", "😘", "smileys"],
  ["yum", "😋", "smileys"],
  ["stuck_out_tongue", "😛", "smileys"],
  ["zany_face", "🤪", "smileys"],
  ["thinking", "🤔", "smileys", ["hmm"]],
  ["zipper_mouth", "🤐", "smileys"],
  ["raised_eyebrow", "🤨", "smileys"],
  ["neutral_face", "😐", "smileys"],
  ["expressionless", "😑", "smileys"],
  ["smirk", "😏", "smileys"],
  ["unamused", "😒", "smileys"],
  ["roll_eyes", "🙄", "smileys"],
  ["grimacing", "😬", "smileys"],
  ["relieved", "😌", "smileys"],
  ["pensive", "😔", "smileys"],
  ["sleepy", "😪", "smileys"],
  ["sleeping", "😴", "smileys"],
  ["mask", "😷", "smileys"],
  ["sunglasses", "😎", "smileys", ["cool"]],
  ["nerd_face", "🤓", "smileys", ["nerd"]],
  ["confused", "😕", "smileys"],
  ["worried", "😟", "smileys"],
  ["open_mouth", "😮", "smileys"],
  ["astonished", "😲", "smileys"],
  ["flushed", "😳", "smileys"],
  ["pleading_face", "🥺", "smileys"],
  ["cry", "😢", "smileys"],
  ["sob", "😭", "smileys"],
  ["scream", "😱", "smileys"],
  ["angry", "😠", "smileys"],
  ["rage", "😡", "smileys"],
  ["cursing", "🤬", "smileys"],
  ["exploding_head", "🤯", "smileys", ["mindblown"]],
  ["partying_face", "🥳", "smileys"],
  ["melting_face", "🫠", "smileys"],
  ["saluting_face", "🫡", "smileys"],
  ["skull", "💀", "smileys", ["dead"]],
  ["clown", "🤡", "smileys"],
  ["ghost", "👻", "smileys"],
  ["alien", "👽", "smileys"],
  ["robot", "🤖", "smileys", ["bot"]],
  ["poop", "💩", "smileys"],
  ["thumbsup", "👍", "gestures", ["+1", "yes"]],
  ["thumbsdown", "👎", "gestures", ["-1", "no"]],
  ["clap", "👏", "gestures"],
  ["raised_hands", "🙌", "gestures"],
  ["pray", "🙏", "gestures", ["thanks", "please"]],
  ["handshake", "🤝", "gestures"],
  ["wave", "👋", "gestures", ["hi", "bye"]],
  ["ok_hand", "👌", "gestures", ["ok"]],
  ["v", "✌️", "gestures", ["peace"]],
  ["crossed_fingers", "🤞", "gestures"],
  ["muscle", "💪", "gestures", ["strong"]],
  ["point_up", "☝️", "gestures"],
  ["point_right", "👉", "gestures"],
  ["point_left", "👈", "gestures"],
  ["eyes", "👀", "gestures", ["look"]],
  ["brain", "🧠", "gestures"],
  ["shrug", "🤷", "gestures"],
  ["facepalm", "🤦", "gestures"],
  ["heart", "❤️", "hearts", ["love"]],
  ["orange_heart", "🧡", "hearts"],
  ["yellow_heart", "💛", "hearts"],
  ["green_heart", "💚", "hearts"],
  ["blue_heart", "💙", "hearts"],
  ["purple_heart", "💜", "hearts"],
  ["black_heart", "🖤", "hearts"],
  ["broken_heart", "💔", "hearts"],
  ["sparkling_heart", "💖", "hearts"],
  ["fire", "🔥", "nature", ["lit", "hot"]],
  ["sparkles", "✨", "nature"],
  ["star", "⭐", "nature"],
  ["star2", "🌟", "nature"],
  ["zap", "⚡", "nature", ["bolt"]],
  ["boom", "💥", "nature"],
  ["rainbow", "🌈", "nature"],
  ["sunny", "☀️", "nature"],
  ["cloud", "☁️", "nature"],
  ["snowflake", "❄️", "nature"],
  ["cat", "🐱", "nature"],
  ["dog", "🐶", "nature"],
  ["frog", "🐸", "nature"],
  ["duck", "🦆", "nature"],
  ["penguin", "🐧", "nature"],
  ["crab", "🦀", "nature", ["rust"]],
  ["bug", "🐛", "nature"],
  ["bee", "🐝", "nature"],
  ["cactus", "🌵", "nature"],
  ["seedling", "🌱", "nature"],
  ["tada", "🎉", "objects", ["party", "congrats"]],
  ["confetti_ball", "🎊", "objects"],
  ["balloon", "🎈", "objects"],
  ["trophy", "🏆", "objects"],
  ["medal", "🏅", "objects"],
  ["crown", "👑", "objects"],
  ["rocket", "🚀", "objects", ["ship", "launch"]],
  ["ship", "🚢", "objects", ["shipit"]],
  ["coffee", "☕", "objects"],
  ["beer", "🍺", "objects"],
  ["pizza", "🍕", "objects"],
  ["taco", "🌮", "objects"],
  ["cake", "🎂", "objects"],
  ["popcorn", "🍿", "objects"],
  ["laptop", "💻", "objects", ["computer"]],
  ["keyboard", "⌨️", "objects"],
  ["wrench", "🔧", "objects"],
  ["hammer", "🔨", "objects"],
  ["gear", "⚙️", "objects"],
  ["package", "📦", "objects"],
  ["bulb", "💡", "objects", ["idea"]],
  ["memo", "📝", "objects", ["note"]],
  ["books", "📚", "objects"],
  ["link", "🔗", "objects"],
  ["lock", "🔒", "objects"],
  ["unlock", "🔓", "objects"],
  ["key", "🔑", "objects"],
  ["bell", "🔔", "objects"],
  ["mute", "🔇", "objects"],
  ["mag", "🔍", "objects", ["search"]],
  ["stopwatch", "⏱️", "objects"],
  ["hourglass", "⏳", "objects"],
  ["camera", "📷", "objects"],
  ["headphones", "🎧", "objects"],
  ["microphone", "🎤", "objects"],
  ["video_game", "🎮", "objects", ["game"]],
  ["dice", "🎲", "objects"],
  ["dart", "🎯", "objects", ["bullseye"]],
  ["moneybag", "💰", "objects"],
  ["gem", "💎", "objects"],
  ["wastebasket", "🗑️", "objects", ["trash"]],
  ["100", "💯", "symbols"],
  ["white_check_mark", "✅", "symbols", ["check", "done"]],
  ["x", "❌", "symbols", ["cross"]],
  ["warning", "⚠️", "symbols", ["warn"]],
  ["question", "❓", "symbols"],
  ["exclamation", "❗", "symbols"],
  ["no_entry", "⛔", "symbols"],
  ["sos", "🆘", "symbols"],
  ["plus", "➕", "symbols"],
  ["minus", "➖", "symbols"],
  ["recycle", "♻️", "symbols"],
  ["arrow_up", "⬆️", "symbols"],
  ["arrow_down", "⬇️", "symbols"],
  ["arrow_right", "➡️", "symbols"],
  ["arrow_left", "⬅️", "symbols"],
  ["red_circle", "🔴", "symbols"],
  ["green_circle", "🟢", "symbols"],
  ["yellow_circle", "🟡", "symbols"],
  ["blue_circle", "🔵", "symbols"],
  ["checkered_flag", "🏁", "symbols"],
  ["pin", "📌", "symbols"],
];

export const standardEmojis: UnicodeEmoji[] = rawStandard.map(
  ([name, char, category, aliases]) => ({
    kind: "unicode",
    name,
    char,
    category,
    aliases,
  }),
);

export const standardEmojiMap: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const e of standardEmojis) {
    m.set(e.name, e.char);
    for (const a of e.aliases ?? []) {
      if (!m.has(a)) m.set(a, e.char);
    }
  }
  return m;
})();

export interface EmojiStore {
  enabled: boolean;
  custom: CustomEmoji[];
  byName: Map<string, CustomEmoji>;
  showCustom: boolean;
  autocomplete: boolean;
  add: (e: CustomEmoji) => void;
  remove: (name: string) => void;
}

export const EmojiContext = createContext<EmojiStore>({
  enabled: false,
  custom: [],
  byName: new Map(),
  showCustom: true,
  autocomplete: true,
  add: () => {},
  remove: () => {},
});

export function useEmojis() {
  return useContext(EmojiContext);
}

export function searchEmojis(
  query: string,
  custom: CustomEmoji[],
  showCustom: boolean,
  limit = 64,
): EmojiItem[] {
  const q = query.trim().toLowerCase();
  const customItems: CustomEmojiItem[] = showCustom
    ? custom.map((e) => ({ kind: "custom", name: e.name, url: e.url, category: "custom" }))
    : [];
  const all: EmojiItem[] = [...customItems, ...standardEmojis];
  if (!q) return all.slice(0, limit);

  const prefix: EmojiItem[] = [];
  const contains: EmojiItem[] = [];
  for (const item of all) {
    const names = item.kind === "unicode" ? [item.name, ...(item.aliases ?? [])] : [item.name];
    if (names.some((n) => n.startsWith(q))) prefix.push(item);
    else if (names.some((n) => n.includes(q))) contains.push(item);
  }
  return [...prefix, ...contains].slice(0, limit);
}

const codeSpanRe = /(```[\s\S]*?```|`[^`\n]+`)/g;
const shortcodeRe = /:([a-z0-9_+-]{1,80}):/gi;

export function CustomEmojiGraphic({
  url,
  size = "sm",
  className,
}: {
  url: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const server = useServer();
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [url]);

  const box = size === "md" ? "size-5" : "size-4";

  if (broken) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-sm bg-surface/80 font-mono text-[0.65rem] leading-none text-faint",
          box,
          className,
        )}
      >
        :
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden",
        box,
        className,
      )}
    >
      <img
        src={server.mediaUrl(url)}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
        className="max-h-full max-w-full object-contain"
      />
    </span>
  );
}

export function emojiToken(item: EmojiItem): string {
  return item.kind === "custom" ? `:${item.name}:` : item.char;
}

export function formatEmojiPlain(text: string): string {
  if (!text.includes(":")) return text;
  return text.replace(shortcodeRe, (full, rawName: string) => {
    return standardEmojiMap.get(rawName.toLowerCase()) ?? full;
  });
}

export function hasEmojiShortcode(
  text: string,
  customByName: Map<string, CustomEmoji>,
  showCustom: boolean,
): boolean {
  if (!text.includes(":")) return false;
  for (const match of text.matchAll(shortcodeRe)) {
    const name = match[1].toLowerCase();
    if (showCustom && customByName.has(name)) return true;
    if (standardEmojiMap.has(name)) return true;
  }
  return false;
}

export function EmojiText({ text }: { text: string }) {
  const server = useServer();
  const { byName, showCustom } = useEmojis();
  if (!text.includes(":")) return <>{text}</>;
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(shortcodeRe)) {
    const start = match.index ?? 0;
    const full = match[0];
    const name = match[1].toLowerCase();
    let replacement: ReactNode | null = null;
    if (showCustom) {
      const custom = byName.get(name);
      if (custom) {
        replacement = (
          <img
            key={start}
            src={server.mediaUrl(custom.url)}
            alt={`:${custom.name}:`}
            title={`:${custom.name}:`}
            loading="lazy"
            className="emoji-inline"
          />
        );
      }
    }
    if (replacement === null) {
      const uni = standardEmojiMap.get(name);
      if (uni) replacement = uni;
    }
    if (replacement === null) continue;
    if (start > last) nodes.push(text.slice(last, start));
    nodes.push(replacement);
    last = start + full.length;
  }
  if (last === 0) return <>{text}</>;
  if (last < text.length) nodes.push(text.slice(last));
  return <>{nodes}</>;
}

export function replaceShortcodes(
  text: string,
  customByName: Map<string, CustomEmoji>,
  showCustom: boolean,
): string {
  if (!text.includes(":")) return text;
  const parts = text.split(codeSpanRe);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(shortcodeRe, (full, rawName: string) => {
      const name = rawName.toLowerCase();
      if (showCustom) {
        const custom = customByName.get(name);
        if (custom) return `![:${custom.name}:](${custom.url}#emoji)`;
      }
      const uni = standardEmojiMap.get(name);
      if (uni) return uni;
      return full;
    });
  }
  return parts.join("");
}
