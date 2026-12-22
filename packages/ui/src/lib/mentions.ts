import { useCallback, useRef, useState, type RefObject } from "react";
import { useServer } from "./server";
import { toast } from "./toast";
import type { GroupMention, MentionKind, MentionPage } from "./types";

export const groupMentions: readonly GroupMention[] = ["everyone", "here"];

export type MutedMentions = Record<GroupMention, number[]>;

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

  const latest = useRef(0);

  const refresh = useCallback(() => {
    const seq = ++latest.current;
    server
      .api<MentionPage>("/mentions")
      .then((fresh) => {
        if (seq === latest.current) setPage(readChannel(fresh, reading.current));
      })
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
