import { useCallback, useState, type RefObject } from "react";
import { api } from "./api";
import type { Settings } from "./settings";
import { toast } from "./toast";
import type { GroupMention, MentionKind, MentionPage } from "./types";

export const groupMentions: readonly GroupMention[] = ["everyone", "here"];

export const mentionMuted = (settings: Settings, channelId: number, kind: MentionKind) =>
  kind !== "direct" && settings.mutedMentions[kind].includes(channelId);

const readChannel = (page: MentionPage, channelId: number | null): MentionPage => ({
  ...page,
  mentions: page.mentions.map((n) => (n.channel.id === channelId ? { ...n, unread: false } : n)),
  unread: page.unread.filter((u) => u.channelId !== channelId),
});

export function useMentions(reading: RefObject<number | null>) {
  const [page, setPage] = useState<MentionPage>({ mentions: [], hasMore: false, unread: [] });

  const refresh = useCallback(() => {
    api<MentionPage>("/mentions")
      .then((fresh) => setPage(readChannel(fresh, reading.current)))
      .catch(() => {});
  }, [reading]);

  const markRead = useCallback((channelId: number) => setPage((p) => readChannel(p, channelId)), []);

  async function loadOlder() {
    const last = page.mentions[page.mentions.length - 1]?.message.id;
    if (last === undefined) return;
    try {
      const older = await api<MentionPage>(`/mentions?before=${last}`);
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
