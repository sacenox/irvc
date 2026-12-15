import { useCallback, useState, type RefObject } from "react";
import { useServer, type ServerClient } from "./server";
import { toast } from "./toast";
import type { GroupMention, MentionKind, MentionPage } from "./types";

export const groupMentions: readonly GroupMention[] = ["everyone", "here"];

export type MutedMentions = Record<GroupMention, number[]>;

export function emptyMutedMentions(): MutedMentions {
  return { everyone: [], here: [] };
}

function normalizeMutedMentions(raw: unknown): MutedMentions {
  if (!raw || typeof raw !== "object") return emptyMutedMentions();
  const obj = raw as Partial<Record<GroupMention, unknown>>;
  const ids = (value: unknown): number[] =>
    Array.isArray(value) ? value.filter((n): n is number => typeof n === "number") : [];
  return { everyone: ids(obj.everyone), here: ids(obj.here) };
}

export function loadMutedMentions(server: ServerClient): MutedMentions {
  const storageKey = server.storageKey("mutedMentions");
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored !== null) return normalizeMutedMentions(JSON.parse(stored));
    if (server.serverId === "web") {
      const legacy = JSON.parse(localStorage.getItem("irvc.settings") ?? "null") as {
        mutedMentions?: unknown;
      } | null;
      if (legacy?.mutedMentions) {
        const migrated = normalizeMutedMentions(legacy.mutedMentions);
        localStorage.setItem(storageKey, JSON.stringify(migrated));
        return migrated;
      }
    }
  } catch {}
  return emptyMutedMentions();
}

export function saveMutedMentions(server: ServerClient, muted: MutedMentions) {
  try {
    localStorage.setItem(server.storageKey("mutedMentions"), JSON.stringify(muted));
  } catch {}
}

export const mentionMuted = (muted: MutedMentions, channelId: number, kind: MentionKind) =>
  kind !== "direct" && muted[kind].includes(channelId);

const readChannel = (page: MentionPage, channelId: number | null): MentionPage => ({
  ...page,
  mentions: page.mentions.map((n) => (n.channel.id === channelId ? { ...n, unread: false } : n)),
  unread: page.unread.filter((u) => u.channelId !== channelId),
});

export function useMentions(reading: RefObject<number | null>) {
  const server = useServer();
  const [page, setPage] = useState<MentionPage>({ mentions: [], hasMore: false, unread: [] });

  const refresh = useCallback(() => {
    server
      .api<MentionPage>("/mentions")
      .then((fresh) => setPage(readChannel(fresh, reading.current)))
      .catch(() => {});
  }, [reading, server]);

  const markRead = useCallback(
    (channelId: number) => setPage((p) => readChannel(p, channelId)),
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

  return { ...page, refresh, markRead, loadOlder };
}
