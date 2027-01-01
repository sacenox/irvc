import { useCallback, useRef, useState, type RefObject } from "react";
import { useServer } from "./server";
import { toast } from "./toast";
import type { GroupMention, MentionKind, MentionPage } from "./types";

export const groupMentions: readonly GroupMention[] = ["everyone", "here"];

export type MutedMentions = Record<GroupMention, number[]>;

export const mentionMuted = (muted: MutedMentions, channelId: number, kind: MentionKind) =>
  kind !== "direct" && muted[kind].includes(channelId);

function isMentionWordChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 45
  );
}

function isAlphaNumChar(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57);
}

function isSpaceChar(code: number): boolean {
  return code === 32 || code === 9 || code === 13 || code === 10;
}

function stripLineCodeAndUrls(line: string): string {
  let out = "";
  const n = line.length;
  for (let i = 0; i < n;) {
    if (line[i] === "`") {
      let run = 0;
      while (i + run < n && line[i + run] === "`") run++;
      let closePos = -1;
      for (let j = i + run; j < n;) {
        if (line[j] === "`") {
          let crun = 0;
          while (j + crun < n && line[j + crun] === "`") crun++;
          if (crun === run) {
            closePos = j + crun;
            break;
          }
          j += crun;
          continue;
        }
        j++;
      }
      if (closePos !== -1) {
        out += " ";
        i = closePos;
        continue;
      }
      out += line.slice(i, i + run);
      i += run;
      continue;
    }
    if (
      (line.startsWith("https://", i) || line.startsWith("http://", i)) &&
      (i === 0 || !isAlphaNumChar(line.charCodeAt(i - 1)))
    ) {
      let j = i;
      while (
        j < n &&
        !isSpaceChar(line.charCodeAt(j)) &&
        line[j] !== "<" &&
        line[j] !== ">" &&
        line[j] !== "(" &&
        line[j] !== ")" &&
        line[j] !== "[" &&
        line[j] !== "]"
      ) {
        j++;
      }
      out += " ";
      i = j;
      continue;
    }
    out += line[i];
    i++;
  }
  return out;
}

function stripCodeAndUrls(body: string): string {
  const lines = body.split("\n");
  const out: string[] = [];
  let fenceChar = "";
  let fenceLen = 0;
  for (const line of lines) {
    let spaces = 0;
    while (spaces < 3 && spaces < line.length && line[spaces] === " ") spaces++;
    const trimmed = line.slice(spaces);
    if (fenceLen > 0) {
      if (trimmed.length >= fenceLen && trimmed[0] === fenceChar) {
        let run = 0;
        while (run < trimmed.length && trimmed[run] === fenceChar) run++;
        if (run >= fenceLen && trimmed.slice(run).trim() === "") {
          fenceLen = 0;
          fenceChar = "";
        }
      }
      out.push("");
      continue;
    }
    if (trimmed.length >= 3 && (trimmed[0] === "`" || trimmed[0] === "~")) {
      const ch = trimmed[0];
      let run = 0;
      while (run < trimmed.length && trimmed[run] === ch) run++;
      if (run >= 3 && (ch === "~" || !trimmed.slice(run).includes("`"))) {
        fenceChar = ch;
        fenceLen = run;
        out.push("");
        continue;
      }
    }
    out.push(stripLineCodeAndUrls(line));
  }
  return out.join("\n");
}

function hasOpeningUnderscore(text: string, limit: number): boolean {
  const lineStart = text.lastIndexOf("\n", limit - 1) + 1;
  for (let i = lineStart; i < limit; i++) {
    if (text[i] !== "_") continue;
    const runStart = i;
    while (i < limit && text[i] === "_") i++;
    if (runStart > lineStart && isAlphaNumChar(text.charCodeAt(runStart - 1))) continue;
    if (i < limit && !isSpaceChar(text.charCodeAt(i))) return true;
  }
  return false;
}

export function extractMentions(body: string): Set<string> {
  const words = new Set<string>();
  const cleaned = stripCodeAndUrls(body);
  const n = cleaned.length;
  for (let i = 0; i < n; i++) {
    if (cleaned[i] !== "@") continue;
    let leftUnderscores = 0;
    let j = i - 1;
    while (j >= 0 && cleaned[j] === "_") {
      leftUnderscores++;
      j--;
    }
    if (j >= 0 && isMentionWordChar(cleaned.charCodeAt(j))) continue;
    let end = i + 1;
    while (end < n && isMentionWordChar(cleaned.charCodeAt(end))) end++;
    if (end === i + 1) continue;
    const raw = cleaned.slice(i + 1, end).toLowerCase();
    words.add(raw);
    let rightUnderscores = 0;
    for (let k = raw.length - 1; k >= 0 && raw[k] === "_"; k--) rightUnderscores++;
    if (rightUnderscores > 0) {
      let trim = 0;
      if (leftUnderscores > 0) trim = Math.min(leftUnderscores, rightUnderscores);
      else if (hasOpeningUnderscore(cleaned, i)) trim = rightUnderscores;
      if (trim > 0 && trim < raw.length) words.add(raw.slice(0, raw.length - trim));
    }
    i = end - 1;
  }
  return words;
}

export function isMentioned(body: string, username: string): boolean {
  return extractMentions(body).has(username.toLowerCase());
}

const readChannel = (page: MentionPage, channelId: number | null): MentionPage => {
  if (channelId === null) return page;
  return {
    ...page,
    mentions: page.mentions.map((n) =>
      n.channel.id === channelId && !n.message.threadRootId ? { ...n, unread: false } : n,
    ),
    unread: page.unread.filter((u) => !(u.channelId === channelId && !u.threadRootId)),
  };
};

const readThread = (
  page: MentionPage,
  threadRootId: number | null,
  upToId?: number,
): MentionPage => {
  if (threadRootId === null) return page;
  const cleared = new Map<string, number>();
  const mentions = page.mentions.map((n) => {
    if (
      n.message.threadRootId === threadRootId &&
      (upToId === undefined || n.message.id <= upToId)
    ) {
      if (n.unread) {
        const key = `${n.channel.id}:${n.kind}`;
        cleared.set(key, (cleared.get(key) ?? 0) + 1);
      }
      return { ...n, unread: false };
    }
    return n;
  });
  if (upToId === undefined) {
    return {
      ...page,
      mentions,
      unread: page.unread.filter((u) => u.threadRootId !== threadRootId),
    };
  }
  const unread = page.unread
    .map((u) => {
      if (u.threadRootId !== threadRootId) return u;
      const dec = cleared.get(`${u.channelId}:${u.kind}`) ?? 0;
      return dec > 0 ? { ...u, count: Math.max(0, u.count - dec) } : u;
    })
    .filter((u) => u.count > 0);
  return { ...page, mentions, unread };
};

export function useMentions(
  readingChannel: RefObject<number | null>,
  readingThread: RefObject<number | null>,
) {
  const server = useServer();
  const [page, setPage] = useState<MentionPage>({ mentions: [], hasMore: false, unread: [] });

  const latest = useRef(0);

  const refresh = useCallback(() => {
    const seq = ++latest.current;
    server
      .api<MentionPage>("/mentions")
      .then((fresh) => {
        if (seq === latest.current) {
          setPage(readThread(readChannel(fresh, readingChannel.current), readingThread.current));
        }
      })
      .catch(() => {});
  }, [readingChannel, readingThread, server]);

  const markRead = useCallback(
    (channelId: number) => setPage((p) => readChannel(p, channelId)),
    [],
  );

  const markThreadRead = useCallback(
    (threadRootId: number, upToId?: number) => setPage((p) => readThread(p, threadRootId, upToId)),
    [],
  );

  async function loadOlder() {
    const last = page.mentions[page.mentions.length - 1]?.message.id;
    if (last === undefined) return;
    try {
      const older = await server.api<MentionPage>(`/mentions?before=${last}`);
      setPage((p) =>
        p.mentions[p.mentions.length - 1]?.message.id === last
          ? { ...p, mentions: [...p.mentions, ...older.mentions], hasMore: older.hasMore }
          : p,
      );
    } catch (e) {
      toast((e as Error).message);
    }
  }

  return { ...page, refresh, markRead, markThreadRead, loadOlder };
}
