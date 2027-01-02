import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AtSign,
  Bell,
  Hash,
  Menu,
  MessageSquare,
  Users,
  MoreHorizontal,
  Pencil,
  PhoneOff,
  Pin,
  RotateCw,
  ScreenShare,
  Search as SearchIcon,
  Settings as SettingsIcon,
  SlidersHorizontal,
  Trash2,
  Video,
  X,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
} from "@ui-sdk/react/alert-dialog";
import { cn } from "cn";
import {
  Button,
  Centered,
  IconButton,
  Menu as MenuPrimitive,
  MenuItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TextInput,
} from "../ui";
import { firstChannel, isChat } from "../lib/channels";
import { AvatarContext, UserAvatar } from "../lib/avatars";
import { createDrafts } from "../lib/drafts";
import { EmojiContext, EmojiText, formatEmojiPlain } from "../lib/emoji";
import { setFaviconBadge } from "../lib/favicon";
import { groupMentions, mentionMuted, useMentions } from "../lib/mentions";
import { useAppSettings, useAppTheme } from "../lib/prefs";
import { usePresence } from "../lib/presence";
import { useSearch } from "../lib/search";
import { useServer, useServerActive } from "../lib/server";
import { useSyncedPrefs } from "../lib/sync";
import { loadThreadWidth, saveThreadWidth, useChannelThreads, useThreads } from "../lib/threads";
import { toast } from "../lib/toast";
import { canAutoReload, triggerReload } from "../lib/update";
import { beep, useVoice, type VoiceState } from "../lib/voice";
import type {
  Channel,
  CustomEmoji,
  Mention,
  Message,
  MessagePage,
  Reaction,
  SearchResult,
  ThreadItem,
  ThreadResponse,
  User,
  UserSummary,
  VoiceOccupant,
} from "../lib/types";
import CallView from "../components/CallView";
import ChannelThreadsPane from "../components/ChannelThreadsPane";
import Composer from "../components/Composer";
import MessageActions from "../components/MessageActions";
import MessageList, { type JumpTarget } from "../components/MessageList";
import { hasMedia } from "../lib/media";
import ScreenShareView from "../components/ScreenShare";
import Sidebar from "../components/Sidebar";
import ThreadPane from "../components/ThreadPane";
import VoiceBar from "../components/VoiceBar";
import MentionsView from "./Mentions";
import SearchView from "./Search";
import SettingsView from "./Settings";
import ThreadsView from "./Threads";

const voiceMessage = (state: VoiceState) => JSON.stringify({ type: "voice", ...state });

const mergeChannel = (prev: Channel, next: Channel): Channel => ({
  ...next,
  unread: next.unread ?? prev.unread,
  unreadThreads: next.unreadThreads ?? prev.unreadThreads,
  unreadMentions: next.unreadMentions ?? prev.unreadMentions,
});

const upsert = (cs: Channel[], c: Channel) =>
  cs.some((x) => x.id === c.id)
    ? cs.map((x) => (x.id === c.id ? mergeChannel(x, c) : x))
    : [...cs, c];

function mergeMessages(prev: Message[], fresh: Message[], same: boolean): Message[] {
  if (fresh.length === 0) return same ? [] : prev;
  const cutoff = fresh[0].id;
  const tail = fresh[fresh.length - 1].id;
  return [
    ...(same ? prev.filter((m) => m.id < cutoff) : []),
    ...fresh,
    ...prev.filter((m) => m.id > tail),
  ];
}

const collapsedMax = 2000;

function loadCollapsed(key: string): Set<number> {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) ?? "[]"));
  } catch {
    return new Set();
  }
}

function loadLastChannel(key: string): number | null {
  try {
    const id = Number(localStorage.getItem(key));
    return id > 0 ? id : null;
  } catch {
    return null;
  }
}

const typingTtl = 5_000;
const typingEvery = 3_000;

function typingLabel(names: string[]) {
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]} are typing…`;
  return "several people are typing…";
}

const previewMax = 2000;

function loadPreviewState(key: string): Record<number, boolean> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}");
  } catch {
    return {};
  }
}

export default function Chat({
  user,
  onLogout,
  active = true,
  serverLabel,
  settingsScope = "all",
  onUnreadChange,
  onVoiceStateChange,
  onRingingChange,
}: {
  user: User;
  onLogout: () => void;
  active?: boolean;
  serverLabel?: string;
  settingsScope?: "all" | "server";
  onUnreadChange?: (count: number) => void;
  onVoiceStateChange?: (inVoice: boolean) => void;
  onRingingChange?: (ringing: boolean) => void;
}) {
  const server = useServer();
  const collapsedKey = server.storageKey("collapsedImages");
  const previewKey = server.storageKey("previewCollapsed");
  const lastChannelKey = server.storageKey(`lastChannel.${user.id}`);
  const threadWidthKey = server.storageKey("threadWidth");
  const [channels, setChannels] = useState<Channel[]>([]);
  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  const [selected, setSelected] = useState<Channel | null>(null);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [selfStatus, setSelfStatus] = useState(user.status ?? "");
  const [selfAvatar, setSelfAvatar] = useState(user.avatar ?? "");
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [feed, setFeed] = useState<{
    channelId: number | null;
    messages: Message[];
    hasMore: boolean;
    hasNewer: boolean;
    epoch: number;
  }>({ channelId: null, messages: [], hasMore: false, hasNewer: false, epoch: 0 });
  const feedRef = useRef(feed);
  feedRef.current = feed;
  const messages = selected && feed.channelId === selected.id ? feed.messages : [];
  const hasMore = selected && feed.channelId === selected.id ? feed.hasMore : false;
  const hasNewer = selected && feed.channelId === selected.id ? feed.hasNewer : false;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const [unread, setUnread] = useState<Record<number, number>>({});
  const [unreadThreads, setUnreadThreads] = useState<Record<number, number>>({});
  const unreadThreadsRef = useRef(unreadThreads);
  unreadThreadsRef.current = unreadThreads;
  const [collapsed, setCollapsed] = useState<Set<number>>(() => loadCollapsed(collapsedKey));
  const [previewState, setPreviewState] = useState<Record<number, boolean>>(() =>
    loadPreviewState(previewKey),
  );
  const [editing, setEditing] = useState<{ id: number; body: string; pane: boolean } | null>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [threadReplyTo, setThreadReplyTo] = useState<Message | null>(null);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const highlightTimer = useRef<number | null>(null);
  const [jumpTarget, setJumpTarget] = useState<JumpTarget | null>(null);
  const [threadJumpTarget, setThreadJumpTarget] = useState<JumpTarget | null>(null);
  const jumpSeq = useRef(0);
  const pendingJump = useRef<{
    channelId: number;
    messageId: number;
    threadRootId: number;
    fullView?: boolean;
    returnTo?: "threads" | "channel-threads" | null;
  } | null>(null);
  const [activeAction, setActiveAction] = useState<{
    message: Message;
    anchor: HTMLElement;
    pane: boolean;
  } | null>(null);
  const [pins, setPins] = useState<Message[]>([]);
  const [showPins, setShowPins] = useState(false);
  const [showChannelThreads, setShowChannelThreads] = useState(false);
  const [thread, setThread] = useState<ThreadResponse | null>(null);
  const threadRef = useRef(thread);
  threadRef.current = thread;
  const threadReq = useRef(0);
  const [loadingThread, setLoadingThread] = useState(false);
  const pendingThreadJumpRead = useRef<{ rootId: number; messageId: number } | null>(null);
  const [threadFullView, setThreadFullView] = useState(false);
  const [threadReturn, setThreadReturn] = useState<"threads" | "channel-threads" | null>(null);
  const [threadWidth, setThreadWidth] = useState<number>(() => loadThreadWidth(threadWidthKey));
  const [voiceRooms, setVoiceRooms] = useState<Record<string, VoiceOccupant[]>>({});
  const [view, setView] = useState<"channel" | "settings" | "mentions" | "threads" | "search">(
    "channel",
  );
  const viewRef = useRef(view);
  viewRef.current = view;
  const showChannelThreadsRef = useRef(showChannelThreads);
  showChannelThreadsRef.current = showChannelThreads;
  const [openShare, setOpenShare] = useState<string | null>(null);
  const [ringing, setRinging] = useState<number | null>(null);
  const [isDesktop, setIsDesktop] = useState(() => matchMedia("(min-width: 768px)").matches);
  const [isLarge, setIsLarge] = useState(() => matchMedia("(min-width: 1024px)").matches);
  const [sidebarOpen, setSidebarOpen] = useState(() => matchMedia("(min-width: 768px)").matches);
  const selectedId = useRef<number | null>(null);
  const isActiveRef = useRef(active);
  isActiveRef.current = active;
  const readingId = useRef<number | null>(null);
  const readingThreadId = useRef<number | null>(null);
  const loaded = useRef<number | null>(null);
  const paging = useRef(false);
  const pagingNewer = useRef(false);
  const rangRef = useRef<number | null>(null);
  const voiceState = useRef<VoiceState>({ channelId: 0, muted: false, deafened: false });
  const { settings, update } = useAppSettings();
  const synced = useSyncedPrefs(user.id);
  const { mutedMentions, hiddenDms, load: loadSynced } = synced;
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  const [focused, setFocused] = useState(() => document.hasFocus());
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const [resyncing, setResyncing] = useState(false);
  const [scrolledUp, setScrolledUp] = useState<string | null>(null);
  const [threadScrolledUp, setThreadScrolledUp] = useState<number | null>(null);
  const unreadSync = useRef({ seq: 0, pending: false });
  const [typing, setTyping] = useState<Record<number, Record<string, number>>>({});
  const lastTypingSent = useRef({ channel: 0, at: 0 });
  const initialBuild = useRef<string | null>(null);
  const [pendingBuild, setPendingBuild] = useState<string | null>(null);
  const [drafts] = useState(createDrafts);
  const [mainBusy, setMainBusy] = useState(false);
  const [threadBusy, setThreadBusy] = useState(false);
  const [customEmojisEnabled, setCustomEmojisEnabled] = useState(true);
  const [customEmojis, setCustomEmojis] = useState<CustomEmoji[]>([]);
  const [confirmDelete] = useState(() => createConfirm<Channel>());
  const mentions = useMentions(readingId, readingThreadId);
  const readMentions = mentions.markRead;
  const readThreadMentions = mentions.markThreadRead;
  const search = useSearch();
  const threads = useThreads(active && view === "threads");
  const channelThreads = useChannelThreads(
    selected?.id ?? null,
    active && view === "channel" && showChannelThreads && !thread,
  );

  useEffect(() => {
    const mq = matchMedia("(min-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => {
      setIsDesktop(e.matches);
      setSidebarOpen(e.matches);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const mq = matchMedia("(min-width: 1024px)");
    const onChange = (e: MediaQueryListEvent) => setIsLarge(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      setVisible(document.visibilityState === "visible");
      setFocused(document.hasFocus());
    };
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  useEffect(() => {
    if (!active) {
      setActiveAction(null);
      confirmDelete.controller.close();
    }
  }, [active, confirmDelete]);

  const flashHighlight = useCallback((id: number) => {
    setHighlightedId(id);
    if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlightedId(null), 1800);
  }, []);

  useEffect(() => {
    server
      .fetchEmojis()
      .then((res) => {
        setCustomEmojisEnabled(res.enabled);
        setCustomEmojis(res.emojis);
      })
      .catch(() => {});
  }, [server]);

  const addCustomEmoji = useCallback((emoji: CustomEmoji) => {
    setCustomEmojis((prev) =>
      [...prev.filter((e) => e.name !== emoji.name), emoji].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
    );
  }, []);

  const removeCustomEmoji = useCallback((name: string) => {
    setCustomEmojis((prev) => prev.filter((e) => e.name !== name));
  }, []);

  const emojiStore = useMemo(
    () => ({
      enabled: customEmojisEnabled,
      custom: customEmojis,
      byName: new Map(customEmojis.map((e) => [e.name, e])),
      showCustom: customEmojisEnabled && settings.showCustomEmojis,
      autocomplete: settings.emojiAutocomplete,
      add: addCustomEmoji,
      remove: removeCustomEmoji,
    }),
    [
      customEmojisEnabled,
      customEmojis,
      settings.showCustomEmojis,
      settings.emojiAutocomplete,
      addCustomEmoji,
      removeCustomEmoji,
    ],
  );

  const avatarStore = useMemo(() => {
    const byId = new Map<number, string>();
    const byUsername = new Map<string, string>();
    for (const u of users) {
      if (u.avatar) {
        byId.set(u.id, u.avatar);
        byUsername.set(u.username, u.avatar);
      }
    }
    if (selfAvatar) {
      byId.set(user.id, selfAvatar);
      byUsername.set(user.username, selfAvatar);
    }
    return {
      enabled: settings.showAvatars,
      byId,
      byUsername,
    };
  }, [settings.showAvatars, users, selfAvatar, user.id, user.username]);

  const handleAvatarChange = useCallback(
    (nextAvatar: string) => {
      setSelfAvatar(nextAvatar);
      setUsers((prev) =>
        prev.map((u) => (u.id === user.id ? { ...u, avatar: nextAvatar || undefined } : u)),
      );
    },
    [user.id],
  );

  const openProfileSettings = useCallback(() => {
    setView("settings");
    if (!isDesktop) setSidebarOpen(false);
    requestAnimationFrame(() => {
      document.getElementById("settings-profile")?.scrollIntoView({ block: "start" });
    });
  }, [isDesktop]);

  const markRead = useCallback(
    (id: number, explicitLastId?: number) => {
      const rendered =
        feedRef.current.channelId === id
          ? feedRef.current.messages[feedRef.current.messages.length - 1]?.id
          : undefined;
      const lastReadMessageId =
        explicitLastId && rendered
          ? Math.max(explicitLastId, rendered)
          : (explicitLastId ?? rendered);
      if (!lastReadMessageId || lastReadMessageId <= 0) return;
      readMentions(id);
      const keepThreads = unreadThreadsRef.current[id] ?? 0;
      setUnread((u) => {
        if ((u[id] ?? 0) === keepThreads) return u;
        const next = { ...u };
        if (keepThreads > 0) next[id] = keepThreads;
        else delete next[id];
        return next;
      });
      server
        .api(`/channels/${id}/read`, {
          method: "POST",
          body: JSON.stringify({ lastReadMessageId }),
        })
        .catch(() => {});
    },
    [server, readMentions],
  );

  const markThreadRead = useCallback(
    (rootId: number, explicitLastId?: number, exact = false) => {
      const replies = threadRef.current?.root.id === rootId ? threadRef.current.replies : [];
      const rendered = replies[replies.length - 1]?.id;
      const lastReadMessageId = exact
        ? explicitLastId
        : explicitLastId && rendered
          ? Math.max(explicitLastId, rendered)
          : (explicitLastId ?? rendered);
      if (!lastReadMessageId || lastReadMessageId <= 0) return;
      readThreadMentions(rootId, exact ? lastReadMessageId : undefined);
      server
        .api(`/messages/${rootId}/thread/read`, {
          method: "POST",
          body: JSON.stringify({ lastReadMessageId }),
        })
        .catch(() => {});
    },
    [server, readThreadMentions],
  );

  const isReading = (id: number) =>
    readingId.current === id && document.visibilityState === "visible" && focusedRef.current;

  const isReadingThread = (rootId: number) =>
    readingThreadId.current === rootId &&
    document.visibilityState === "visible" &&
    focusedRef.current;

  const fetchChannels = useCallback(
    async (onChannels?: (cs: Channel[]) => void) => {
      const seq = ++unreadSync.current.seq;
      unreadSync.current.pending = true;
      try {
        const cs = await server.api<Channel[]>("/channels");
        if (seq !== unreadSync.current.seq) return;
        onChannels?.(cs);
        const current =
          document.visibilityState === "visible" && focusedRef.current ? readingId.current : null;
        const currentHasMessages =
          current !== null &&
          feedRef.current.channelId === current &&
          feedRef.current.messages.length > 0;
        const nextUnread: Record<number, number> = {};
        const nextThreads: Record<number, number> = {};
        let markCurrent = false;
        for (const c of cs) {
          const total = c.unread ?? 0;
          const threadsCount = c.unreadThreads ?? 0;
          const topCount = Math.max(0, total - threadsCount);
          if (threadsCount > 0) nextThreads[c.id] = threadsCount;
          if (c.id === current && currentHasMessages) {
            if (threadsCount > 0) nextUnread[c.id] = threadsCount;
            if (topCount > 0) markCurrent = true;
          } else if (total > 0) {
            nextUnread[c.id] = total;
          }
        }
        setUnreadThreads(nextThreads);
        setUnread(nextUnread);
        if (current !== null && markCurrent) markRead(current);
      } catch {
      } finally {
        if (seq === unreadSync.current.seq) unreadSync.current.pending = false;
      }
    },
    [server, markRead],
  );

  const syncChannels = useCallback(
    (selectInitial: boolean) => {
      const prefs = loadSynced();
      void fetchChannels(async (cs) => {
        setChannels(cs);
        if (!selectInitial) return;
        const hidden = (await prefs).filter((p) => p.hidden).map((p) => p.channelId);
        const last = loadLastChannel(lastChannelKey);
        const restored = cs.find(
          (c) => c.id === last && isChat(c) && !(c.type === "dm" && hidden.includes(c.id)),
        );
        setSelected((s) => s ?? restored ?? firstChannel(cs));
      });
    },
    [fetchChannels, lastChannelKey, loadSynced],
  );

  const syncChannel = useCallback(
    (id: number) => {
      server
        .api<MessagePage>(`/channels/${id}/messages`)
        .then((page) => {
          if (selectedId.current !== id) return;
          const same = loaded.current === id;
          loaded.current = id;
          setFeed((prev) => {
            if (same && prev.channelId === id && prev.hasNewer) return prev;
            const prevMessages = prev.channelId === id ? prev.messages : [];
            const first = page.messages[0]?.id;
            if (same && page.hasMore && !prevMessages.some((m) => m.id === first)) {
              const beforeGap = prevMessages.filter((m) => m.id < first);
              if (beforeGap.length > 0) return { ...prev, messages: beforeGap, hasNewer: true };
            }
            const keptOlder =
              same &&
              page.messages.length > 0 &&
              prevMessages.length > 0 &&
              prevMessages[0].id < page.messages[0].id;
            return {
              channelId: id,
              messages: mergeMessages(prevMessages, page.messages, same),
              hasMore: keptOlder ? prev.hasMore : page.hasMore,
              hasNewer: false,
              epoch: prev.epoch,
            };
          });
        })
        .catch(() => {})
        .finally(() => {
          if (selectedId.current === id) setResyncing(false);
        });
      server
        .api<Message[]>(`/channels/${id}/pins`)
        .then((p) => {
          if (selectedId.current === id) setPins(p);
        })
        .catch(() => {});
    },
    [server],
  );

  const { connected, send } = usePresence(
    (ev) => {
      if (server.enableBuildReload && ev.build) {
        if (initialBuild.current === null) {
          initialBuild.current = ev.build;
        } else if (ev.build !== initialBuild.current) {
          setPendingBuild(ev.build);
        }
      }
      if (ev.type === "pong") return;
      if (ev.type === "presence") {
        setOnline(new Set(ev.users ?? []));
        if (ev.roster) {
          setUsers(ev.roster);
          const me = ev.roster.find((u) => u.id === user.id);
          if (me) {
            setSelfStatus(me.status ?? "");
            setSelfAvatar(me.avatar ?? "");
          }
        }
        setVoiceRooms(ev.voice ?? {});
      } else if (ev.type === "channel" && ev.channel) {
        setChannels((cs) => upsert(cs, ev.channel!));
      } else if (ev.type === "mentions") {
        mentions.refresh();
      } else if (ev.type === "read_state") {
        void fetchChannels();
        mentions.refresh();
      } else if (ev.type === "settings" && ev.prefs) {
        synced.apply(ev.prefs);
        mentions.refresh();
      } else if (ev.type === "channel_delete" && ev.channelId) {
        mentions.refresh();
        search.removeChannel(ev.channelId);
        drafts.discard((key) => key.startsWith(`${ev.channelId}:`));
        if (threads.channelId === String(ev.channelId)) threads.setChannelId("all");
        if (isActiveRef.current && viewRef.current === "threads") threads.refresh();
        setChannels((cs) => cs.filter((c) => c.id !== ev.channelId));
        setUnread((u) => {
          const { [ev.channelId!]: _, ...rest } = u;
          return rest;
        });
        setUnreadThreads((u) => {
          const { [ev.channelId!]: _, ...rest } = u;
          return rest;
        });
      } else if (ev.type === "ring" && ev.channelId) {
        if (voice.channel?.id === ev.channelId) return;
        setRinging(ev.channelId);
        const dm = channels.find((c) => c.id === ev.channelId);
        if (dm) open(dm);
        else
          server
            .api<Channel[]>("/channels")
            .then((cs) => {
              setChannels(cs);
              const c = cs.find((x) => x.id === ev.channelId);
              if (c) open(c);
            })
            .catch(() => {});
      } else if (ev.type === "typing") {
        if (!settings.typingIndicator || !ev.channelId || !ev.username) return;
        if (ev.username === user.username) return;
        setTyping((t) => ({
          ...t,
          [ev.channelId!]: { ...t[ev.channelId!], [ev.username!]: Date.now() },
        }));
      } else if (ev.type === "ring_end" && ev.channelId) {
        setRinging((r) => (r === ev.channelId ? null : r));
      } else if (ev.type === "emoji_add" && ev.emoji) {
        addCustomEmoji(ev.emoji);
      } else if (ev.type === "emoji_delete" && ev.emojiName) {
        removeCustomEmoji(ev.emojiName);
      } else if ((ev.type === "pin" || ev.type === "unpin") && ev.message) {
        const pinned = ev.message;
        if (pinned.channelId !== selectedId.current) return;
        setPins((p) =>
          ev.type === "pin"
            ? [...p.filter((m) => m.id !== pinned.id), pinned].sort((a, b) => a.id - b.id)
            : p.filter((m) => m.id !== pinned.id),
        );
      } else if (ev.message) {
        const msg = ev.message;
        const rootId = msg.threadRootId ?? 0;
        const touchesThreads =
          (ev.type === "message" && rootId > 0) ||
          ev.type === "message_edit" ||
          ev.type === "message_delete";
        if (touchesThreads && isActiveRef.current) {
          if (viewRef.current === "threads") threads.refresh();
          if (showChannelThreadsRef.current && msg.channelId === selectedId.current) {
            channelThreads.refresh();
          }
        }
        if (ev.type === "message_edit") {
          search.updateMessage(msg);
          if (!rootId && isReading(msg.channelId)) {
            markRead(msg.channelId);
          } else if (rootId > 0 && isReadingThread(rootId)) {
            markThreadRead(rootId);
          }
        } else if (ev.type === "message_delete") {
          search.removeMessage(msg.id);
          drafts.discard((key) => key === `${msg.channelId}:${msg.id}`);
          void fetchChannels();
          mentions.refresh();
        }
        if (ev.type === "message") {
          setTyping((t) => {
            const { [msg.username]: _, ...rest } = t[msg.channelId] ?? {};
            return t[msg.channelId] ? { ...t, [msg.channelId]: rest } : t;
          });
          if (!channelsRef.current.some((c) => c.id === msg.channelId)) {
            void fetchChannels(setChannels);
          }
          if (rootId > 0) {
            if (isReadingThread(rootId)) {
              markThreadRead(rootId, msg.id);
            } else if (
              channelsRef.current.find((c) => c.id === msg.channelId)?.type === "dm" &&
              msg.username !== user.username
            ) {
              setUnread((u) => ({
                ...u,
                [msg.channelId]: (u[msg.channelId] ?? 0) + 1,
              }));
              setUnreadThreads((u) => ({
                ...u,
                [msg.channelId]: (u[msg.channelId] ?? 0) + 1,
              }));
              if (unreadSync.current.pending) void fetchChannels();
            }
          } else if (isReading(msg.channelId)) {
            markRead(msg.channelId, msg.id);
          } else if (msg.username !== user.username) {
            setUnread((u) => ({
              ...u,
              [msg.channelId]: (u[msg.channelId] ?? 0) + 1,
            }));
            if (unreadSync.current.pending) void fetchChannels();
          }
        }
        if (msg.channelId === selectedId.current) {
          if (ev.type === "message") {
            if (rootId) {
              setFeed((prev) =>
                prev.channelId !== msg.channelId
                  ? prev
                  : {
                      ...prev,
                      messages: prev.messages.map((m) => {
                        if (m.id !== rootId) return m;
                        const existing = m.threadUsers ?? [];
                        const nextUsers = existing.includes(msg.username)
                          ? existing
                          : [msg.username, ...existing].slice(0, 3);
                        return {
                          ...m,
                          threadCount: (m.threadCount ?? 0) + 1,
                          threadLastAt: msg.createdAt,
                          threadUsers: nextUsers,
                        };
                      }),
                    },
              );
              setThread((t) =>
                t && t.root.id === rootId
                  ? {
                      ...t,
                      replies: t.replies.some((r) => r.id === msg.id)
                        ? t.replies
                        : [...t.replies, msg],
                    }
                  : t,
              );
            } else {
              setFeed((prev) => {
                if (prev.channelId !== msg.channelId) {
                  return {
                    channelId: msg.channelId,
                    messages: [msg],
                    hasMore: false,
                    hasNewer: false,
                    epoch: prev.epoch,
                  };
                }
                if (prev.hasNewer) return prev;
                return prev.messages.some((m) => m.id === msg.id)
                  ? prev
                  : { ...prev, messages: [...prev.messages, msg] };
              });
            }
          } else if (ev.type === "message_edit") {
            const excerpt = msg.body.replace(/\s+/g, " ");
            const patchReply = (m: Message): Message =>
              m.id === msg.id
                ? msg
                : m.replyTo?.id === msg.id
                  ? { ...m, replyTo: { ...m.replyTo, body: excerpt } }
                  : m;
            if (rootId) {
              setThread((t) =>
                t && t.root.id === rootId ? { ...t, replies: t.replies.map(patchReply) } : t,
              );
            } else {
              setFeed((prev) =>
                prev.channelId !== msg.channelId
                  ? prev
                  : { ...prev, messages: prev.messages.map(patchReply) },
              );
              setPins((prev) => prev.map(patchReply));
              setThread((t) =>
                t && t.root.id === msg.id
                  ? { ...t, root: msg, replies: t.replies.map(patchReply) }
                  : t,
              );
            }
          } else if (ev.type === "message_delete") {
            const deletedId = msg.id;
            const markDeletedReply = (m: Message): Message =>
              m.replyTo?.id === deletedId ? { ...m, replyTo: { id: deletedId, deleted: true } } : m;
            if (rootId) {
              setFeed((prev) =>
                prev.channelId !== msg.channelId
                  ? prev
                  : {
                      ...prev,
                      messages: prev.messages.map((m) =>
                        m.id === rootId
                          ? { ...m, threadCount: Math.max(0, (m.threadCount ?? 1) - 1) }
                          : m,
                      ),
                    },
              );
              setThread((t) =>
                t && t.root.id === rootId
                  ? {
                      ...t,
                      replies: t.replies.filter((r) => r.id !== deletedId).map(markDeletedReply),
                    }
                  : t,
              );
              setThreadReplyTo((r) => (r?.id === deletedId ? null : r));
            } else {
              setFeed((prev) =>
                prev.channelId !== msg.channelId
                  ? prev
                  : {
                      ...prev,
                      messages: prev.messages
                        .filter((m) => m.id !== deletedId)
                        .map(markDeletedReply),
                    },
              );
              setPins((prev) => prev.filter((m) => m.id !== deletedId).map(markDeletedReply));
              setReplyTo((r) => (r?.id === deletedId ? null : r));
              setThread((t) => {
                if (t && t.root.id === deletedId) {
                  setThreadFullView(false);
                  setThreadReturn(null);
                  return null;
                }
                return t;
              });
              setThreadReplyTo((r) => (r?.id === deletedId ? null : r));
            }
          }
        }
      }
    },
    (reconnected) => {
      send(voiceMessage(voiceState.current));
      mentions.refresh();
      if (!reconnected) return;
      syncChannels(channels.length === 0);
      if (isChat(selected)) {
        readingId.current = null;
        setResyncing(true);
        syncChannel(selected.id);
      }
      if (isActiveRef.current && viewRef.current === "threads") threads.refresh();
      if (isActiveRef.current && showChannelThreadsRef.current) channelThreads.refresh();
      const openRoot = threadRef.current?.root;
      if (openRoot && selectedId.current === openRoot.channelId) {
        const req = ++threadReq.current;
        server
          .api<ThreadResponse>(`/messages/${openRoot.id}/thread`)
          .then((data) => {
            if (threadReq.current === req && selectedId.current === openRoot.channelId) {
              setThread(data);
            }
          })
          .catch(() => {});
      }
    },
    onLogout,
  );

  const voice = useVoice(settings, (state) => {
    voiceState.current = state;
    send(voiceMessage(state));
  });
  const theme = useAppTheme();

  const inVoice = voice.channel !== null;
  useEffect(() => {
    onVoiceStateChange?.(inVoice);
  }, [onVoiceStateChange, inVoice]);

  useEffect(() => {
    return () => onVoiceStateChange?.(false);
  }, [onVoiceStateChange]);

  const isRinging = ringing !== null;
  useEffect(() => {
    onRingingChange?.(isRinging);
  }, [onRingingChange, isRinging]);

  useEffect(() => {
    return () => onRingingChange?.(false);
  }, [onRingingChange]);

  useEffect(() => {
    if (ringing === null) return;
    const timeout = setTimeout(() => setRinging(null), 30_000);
    const sound = settings.ringSound ? (beep(880), setInterval(() => beep(880), 2000)) : 0;
    return () => {
      clearTimeout(timeout);
      clearInterval(sound);
    };
  }, [ringing, settings.ringSound]);

  useEffect(() => {
    if (ringing !== null && voice.channel?.id === ringing) setRinging(null);
  }, [ringing, voice.channel]);

  useEffect(() => {
    const started = rangRef.current;
    if (started === null || voice.channel?.id === started) return;
    rangRef.current = null;
    server.api(`/channels/${started}/ring`, { method: "DELETE" }).catch(() => {});
  }, [server, voice.channel]);

  const share = voice.shares.find((s) => s.id === openShare) ?? null;
  const showingShare = view === "channel" && share !== null;
  const listKey = `${selected?.id}-${feed.epoch}`;
  const mainCovered =
    (!isLarge && (thread !== null || showChannelThreads || (showPins && pins.length > 0))) ||
    (!isDesktop && sidebarOpen);
  const reading =
    active &&
    visible &&
    focused &&
    view === "channel" &&
    !showingShare &&
    !loadingThread &&
    !(thread && threadFullView) &&
    !mainCovered &&
    isChat(selected) &&
    feed.channelId === selected.id &&
    loaded.current === selected.id &&
    !feed.hasNewer &&
    !resyncing &&
    scrolledUp !== listKey
      ? selected.id
      : null;
  readingId.current = reading;
  const viewingThread =
    active &&
    visible &&
    focused &&
    view === "channel" &&
    !showingShare &&
    !(!isDesktop && sidebarOpen) &&
    thread !== null &&
    isChat(selected) &&
    thread.root.channelId === selected.id
      ? thread.root.id
      : null;
  const readingThread =
    viewingThread !== null && threadScrolledUp !== viewingThread ? viewingThread : null;
  readingThreadId.current = readingThread;

  const channelTopMentions: Record<number, number> = {};
  const channelThreadMentions: Record<number, number> = {};
  const channelMentions: Record<number, number> = {};
  let unreadMentions = 0;
  for (const u of mentions.unread) {
    if (mentionMuted(mutedMentions, u.channelId, u.kind)) continue;
    unreadMentions += u.count;
    channelMentions[u.channelId] = (channelMentions[u.channelId] ?? 0) + u.count;
    if (u.threadRootId) {
      channelThreadMentions[u.channelId] = (channelThreadMentions[u.channelId] ?? 0) + u.count;
    } else {
      channelTopMentions[u.channelId] = (channelTopMentions[u.channelId] ?? 0) + u.count;
    }
  }
  const channelBadge: Record<number, number> = {};
  const badgeIds = new Set<number>([
    ...channels.map((c) => c.id),
    ...Object.keys(unread).map(Number),
    ...Object.keys(channelMentions).map(Number),
  ]);
  for (const id of badgeIds) {
    const ch = channels.find((c) => c.id === id);
    const u = unread[id] ?? 0;
    const thr = unreadThreads[id] ?? 0;
    const top = Math.max(0, u - thr);
    const count =
      ch?.type === "dm"
        ? Math.max(top, channelTopMentions[id] ?? 0) + Math.max(thr, channelThreadMentions[id] ?? 0)
        : Math.max(u, channelTopMentions[id] ?? 0) + (channelThreadMentions[id] ?? 0);
    if (count > 0) channelBadge[id] = count;
  }
  const unreadCount = Object.values(channelBadge).reduce((a, b) => a + b, 0);
  const hasUnread = unreadCount > 0;

  useEffect(() => {
    onUnreadChange?.(unreadCount);
  }, [onUnreadChange, unreadCount]);

  useEffect(() => {
    if (!server.enableDocumentTitle) return;
    document.title = unreadCount > 0 ? `(${unreadCount}) irvc` : "irvc";
    setFaviconBadge(hasUnread);
  }, [server.enableDocumentTitle, unreadCount, hasUnread]);

  useEffect(() => {
    if (!server.enableDocumentTitle) return;
    return () => {
      document.title = "irvc";
      setFaviconBadge(false);
    };
  }, [server.enableDocumentTitle]);

  const updateBusy =
    voice.channel !== null || editing !== null || mainBusy || threadBusy || drafts.any();

  useEffect(() => {
    if (!server.enableBuildReload || !pendingBuild || !canAutoReload(pendingBuild)) return;
    if (!updateBusy) {
      const id = window.setTimeout(() => triggerReload(pendingBuild), 800);
      return () => window.clearTimeout(id);
    }
    const onHidden = () => {
      if (document.visibilityState === "hidden" && voice.channel === null) {
        triggerReload(pendingBuild);
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [server.enableBuildReload, pendingBuild, updateBusy, voice.channel]);

  useEffect(() => {
    try {
      const ids = [...collapsed].sort((a, b) => a - b).slice(-collapsedMax);
      localStorage.setItem(collapsedKey, JSON.stringify(ids));
    } catch {}
  }, [collapsedKey, collapsed]);

  const anyTyping = Object.values(typing).some((c) => Object.keys(c).length > 0);
  useEffect(() => {
    if (!anyTyping) return;
    const id = setInterval(() => {
      const cutoff = Date.now() - typingTtl;
      setTyping((t) => {
        let changed = false;
        const next: typeof t = {};
        for (const [ch, users] of Object.entries(t)) {
          const live = Object.fromEntries(Object.entries(users).filter(([, at]) => at > cutoff));
          if (Object.keys(live).length !== Object.keys(users).length) changed = true;
          if (Object.keys(live).length) next[Number(ch)] = live;
          else if (Object.keys(users).length) changed = true;
        }
        return changed ? next : t;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [anyTyping]);

  useEffect(() => {
    if (!settings.typingIndicator) setTyping({});
  }, [settings.typingIndicator]);

  function sendTyping() {
    if (!settings.typingIndicator || !selected) return;
    const now = Date.now();
    const last = lastTypingSent.current;
    if (last.channel === selected.id && now - last.at < typingEvery) return;
    lastTypingSent.current = { channel: selected.id, at: now };
    send(JSON.stringify({ type: "typing", channelId: selected.id }));
  }

  const activeActionRef = useRef(activeAction);
  activeActionRef.current = activeAction;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const threadReplyRef = useRef(threadReplyTo);
  threadReplyRef.current = threadReplyTo;

  useEffect(() => {
    if (!active || (!thread && !showChannelThreads && !showPins)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (activeActionRef.current || editingRef.current) return;
      if (threadReplyRef.current) {
        setThreadReplyTo(null);
        return;
      }
      if (thread) {
        threadReq.current++;
        pendingThreadJumpRead.current = null;
        setLoadingThread(false);
        setActiveAction(null);
        setThread(null);
        setThreadScrolledUp(null);
        setThreadReplyTo(null);
        setThreadJumpTarget(null);
        setThreadFullView(false);
        setThreadReturn(null);
        return;
      }
      if (showPins) {
        setShowPins(false);
        return;
      }
      setShowChannelThreads(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, thread, showChannelThreads, showPins]);

  useEffect(() => {
    selectedId.current = selected?.id ?? null;
    threadReq.current++;
    pendingThreadJumpRead.current = null;
    setLoadingThread(false);
    setEditing(null);
    setReplyTo(null);
    setThreadReplyTo(null);
    setActiveAction(null);
    setThread(null);
    setThreadScrolledUp(null);
    setThreadFullView(false);
    setThreadReturn(null);
    setShowChannelThreads(false);
  }, [selected]);

  useEffect(() => {
    if (!isChat(selected)) return;
    try {
      localStorage.setItem(lastChannelKey, String(selected.id));
    } catch {}
  }, [selected, lastChannelKey]);

  useEffect(() => {
    if (selected && !channels.some((c) => c.id === selected.id)) {
      setSelected(firstChannel(channels));
    }
  }, [channels, selected]);

  useEffect(() => {
    syncChannels(true);
    server
      .api<UserSummary[]>("/users")
      .then(setUsers)
      .catch(() => {});
  }, [server, syncChannels]);

  useEffect(() => {
    setPins([]);
    setShowPins(false);
    if (!isChat(selected)) {
      setFeed((prev) => ({
        channelId: null,
        messages: [],
        hasMore: false,
        hasNewer: false,
        epoch: prev.epoch,
      }));
      setJumpTarget(null);
      setThreadJumpTarget(null);
      return;
    }
    const id = selected.id;
    loaded.current = null;
    paging.current = false;
    pagingNewer.current = false;
    setFeed((prev) => ({
      channelId: id,
      messages: [],
      hasMore: false,
      hasNewer: false,
      epoch: prev.epoch,
    }));
    setLoadingOlder(false);
    setLoadingNewer(false);

    const jump = pendingJump.current?.channelId === id ? pendingJump.current : null;
    if (jump) {
      pendingJump.current = null;
      const channelTarget = jump.threadRootId || jump.messageId;
      const seq = ++jumpSeq.current;
      setJumpTarget({ id: channelTarget, seq });
      setThreadJumpTarget(null);
      server
        .api<MessagePage>(`/channels/${id}/messages?around=${channelTarget}`)
        .then((page) => {
          if (selectedId.current !== id) return;
          loaded.current = id;
          setFeed((prev) => ({
            channelId: id,
            messages: page.messages,
            hasMore: page.hasMore,
            hasNewer: Boolean(page.hasNewer),
            epoch: prev.epoch,
          }));
          if (!jump.threadRootId) flashHighlight(jump.messageId);
        })
        .catch(() => {})
        .finally(() => {
          if (selectedId.current === id) setResyncing(false);
        });
      server
        .api<Message[]>(`/channels/${id}/pins`)
        .then((p) => {
          if (selectedId.current === id) setPins(p);
        })
        .catch(() => {});
      if (jump.threadRootId > 0) {
        const req = ++threadReq.current;
        setLoadingThread(true);
        setThreadFullView(Boolean(jump.fullView));
        pendingThreadJumpRead.current =
          jump.messageId !== jump.threadRootId
            ? { rootId: jump.threadRootId, messageId: jump.messageId }
            : null;
        server
          .api<ThreadResponse>(`/messages/${jump.threadRootId}/thread`)
          .then((data) => {
            if (threadReq.current !== req || selectedId.current !== id) return;
            setThread(data);
            setThreadFullView(Boolean(jump.fullView));
            setThreadReturn(jump.returnTo ?? null);
            if (jump.messageId !== jump.threadRootId) {
              const tSeq = ++jumpSeq.current;
              setThreadJumpTarget({ id: jump.messageId, seq: tSeq });
              flashHighlight(jump.messageId);
            } else {
              flashHighlight(jump.threadRootId);
            }
          })
          .catch((e: Error) => {
            if (threadReq.current === req) {
              pendingThreadJumpRead.current = null;
              setThreadFullView(false);
              toast(e.message);
            }
          })
          .finally(() => {
            if (threadReq.current === req) setLoadingThread(false);
          });
      }
      return;
    }

    setJumpTarget(null);
    setThreadJumpTarget(null);
    syncChannel(id);
  }, [server, selected, syncChannel, flashHighlight]);

  async function loadOlder() {
    const id = selected?.id;
    const before = messages[0]?.id;
    if (
      id === undefined ||
      before === undefined ||
      loaded.current !== id ||
      paging.current ||
      !hasMore
    )
      return;
    paging.current = true;
    setLoadingOlder(true);
    try {
      const page = await server.api<MessagePage>(`/channels/${id}/messages?before=${before}`);
      if (selectedId.current !== id) return;
      setFeed((prev) =>
        prev.channelId !== id
          ? prev
          : { ...prev, messages: [...page.messages, ...prev.messages], hasMore: page.hasMore },
      );
    } catch {
    } finally {
      paging.current = false;
      if (selectedId.current === id) setLoadingOlder(false);
    }
  }

  async function loadNewer() {
    const id = selected?.id;
    const after = messages[messages.length - 1]?.id;
    if (
      id === undefined ||
      after === undefined ||
      loaded.current !== id ||
      pagingNewer.current ||
      !hasNewer
    )
      return;
    pagingNewer.current = true;
    setLoadingNewer(true);
    try {
      const page = await server.api<MessagePage>(`/channels/${id}/messages?after=${after}`);
      if (selectedId.current !== id) return;
      setFeed((prev) =>
        prev.channelId !== id
          ? prev
          : {
              ...prev,
              messages: [...prev.messages, ...page.messages],
              hasNewer: Boolean(page.hasNewer),
            },
      );
    } catch {
    } finally {
      pagingNewer.current = false;
      if (selectedId.current === id) setLoadingNewer(false);
    }
  }

  function jumpToLatest() {
    if (!isChat(selected) || selectedId.current !== selected.id) return;
    const id = selected.id;
    loaded.current = null;
    paging.current = false;
    pagingNewer.current = false;
    setJumpTarget(null);
    setFeed((prev) => ({
      channelId: id,
      messages: [],
      hasMore: false,
      hasNewer: false,
      epoch: prev.epoch + 1,
    }));
    syncChannel(id);
  }

  const latestTopMessageId =
    selected && feed.channelId === selected.id
      ? (feed.messages[feed.messages.length - 1]?.id ?? 0)
      : 0;
  useEffect(() => {
    if (reading !== null && latestTopMessageId > 0) markRead(reading, latestTopMessageId);
  }, [reading, latestTopMessageId, markRead]);

  const latestThreadReplyId =
    thread && thread.replies.length > 0 ? thread.replies[thread.replies.length - 1].id : 0;
  useEffect(() => {
    if (readingThread !== null && latestThreadReplyId > 0) {
      if (pendingThreadJumpRead.current?.rootId === readingThread) {
        pendingThreadJumpRead.current = null;
      }
      markThreadRead(readingThread, latestThreadReplyId);
      return;
    }
    const jumpRead = pendingThreadJumpRead.current;
    if (jumpRead && viewingThread === jumpRead.rootId && latestThreadReplyId > 0) {
      pendingThreadJumpRead.current = null;
      markThreadRead(jumpRead.rootId, jumpRead.messageId, true);
    }
  }, [readingThread, viewingThread, latestThreadReplyId, markThreadRead]);

  function showShare(id: string) {
    setOpenShare(id);
    setView("channel");
  }

  function open(c: Channel) {
    if (selected?.id === c.id && threadFullView) setThreadFullView(false);
    setShowChannelThreads(false);
    setSelected(c);
    if (c.type === "dm") synced.setHidden(c.id, false);
    setView("channel");
    setOpenShare(null);
    if (!isDesktop) setSidebarOpen(false);
  }

  function openMentions() {
    setSelected(null);
    setView("mentions");
    setOpenShare(null);
    if (!isDesktop) setSidebarOpen(false);
  }

  function openThreads() {
    setSelected(null);
    setView("threads");
    setOpenShare(null);
    if (!isDesktop) setSidebarOpen(false);
  }

  function openSearch() {
    setSelected(null);
    setView("search");
    setOpenShare(null);
    if (!isDesktop) setSidebarOpen(false);
  }

  function openThreadItem(item: ThreadItem, fullView = false) {
    const ch = channels.find((x) => x.id === item.channel.id) ?? item.channel;
    setChannels((cs) => upsert(cs, ch));
    if (ch.type === "dm") synced.setHidden(ch.id, false);
    pendingJump.current = {
      channelId: ch.id,
      messageId: item.message.id,
      threadRootId: item.message.id,
      fullView,
      returnTo: "threads",
    };
    setSelected(ch);
    setView("channel");
    setOpenShare(null);
    if (!isDesktop) setSidebarOpen(false);
  }

  function openSearchResult(result: SearchResult) {
    const ch = channels.find((x) => x.id === result.channel.id) ?? result.channel;
    setChannels((cs) => upsert(cs, ch));
    if (ch.type === "dm") synced.setHidden(ch.id, false);
    pendingJump.current = {
      channelId: ch.id,
      messageId: result.message.id,
      threadRootId: result.message.threadRootId ?? 0,
    };
    setSelected(ch);
    setView("channel");
    setOpenShare(null);
    if (!isDesktop) setSidebarOpen(false);
  }

  function openMention(item: Mention) {
    const ch = channels.find((x) => x.id === item.channel.id) ?? item.channel;
    setChannels((cs) => upsert(cs, ch));
    if (ch.type === "dm") synced.setHidden(ch.id, false);
    if (item.message.threadRootId) {
      pendingJump.current = {
        channelId: ch.id,
        messageId: item.message.id,
        threadRootId: item.message.threadRootId,
      };
      setSelected(ch);
      setView("channel");
      setOpenShare(null);
      if (!isDesktop) setSidebarOpen(false);
      return;
    }
    open(ch);
  }

  function startCall(c: Channel) {
    rangRef.current = c.id;
    voice.join(c);
    server.api(`/channels/${c.id}/ring`, { method: "POST" }).catch(() => {});
  }

  async function selectUser(u: UserSummary) {
    try {
      const dm = await server.api<Channel>(`/dms/${u.id}`, { method: "POST" });
      setChannels((cs) => upsert(cs, dm));
      open(dm);
    } catch (e) {
      toast(e instanceof Error ? e.message : "could not open direct message");
    }
  }

  async function createGroup(userIds: number[]) {
    try {
      const group = await server.api<Channel>("/groups", {
        method: "POST",
        body: JSON.stringify({ userIds }),
      });
      setChannels((cs) => upsert(cs, group));
      open(group);
    } catch (e) {
      toast((e as Error).message);
    }
  }

  function addMember(c: Channel, u: UserSummary) {
    server
      .api(`/channels/${c.id}/members`, {
        method: "POST",
        body: JSON.stringify({ userId: u.id }),
      })
      .catch((e: Error) => toast(e.message));
  }

  function leaveGroup(c: Channel) {
    server
      .api(`/channels/${c.id}/members`, { method: "DELETE" })
      .catch((e: Error) => toast(e.message));
  }

  async function createChannel(type: "text" | "voice", name: string) {
    try {
      const channel = await server.api<Channel>("/channels", {
        method: "POST",
        body: JSON.stringify({ type, name }),
      });
      setChannels((cs) => upsert(cs, channel));
    } catch (e) {
      toast(e instanceof Error ? e.message : "could not create channel");
    }
  }

  async function saveStatus(status: string) {
    try {
      const updated = await server.api<User>("/me/status", {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      setSelfStatus(updated.status ?? "");
      setUsers((prev) =>
        prev.map((u) => (u.id === user.id ? { ...u, status: updated.status } : u)),
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : "could not update status");
      throw e;
    }
  }

  async function saveTopic(channelId: number, topic: string) {
    try {
      const updated = await server.api<Channel>(`/channels/${channelId}/topic`, {
        method: "PATCH",
        body: JSON.stringify({ topic }),
      });
      setChannels((cs) => upsert(cs, updated));
    } catch (e) {
      toast(e instanceof Error ? e.message : "could not update topic");
      throw e;
    }
  }

  async function deleteChannel(c: Channel) {
    if (c.type === "text" && !(await confirmDelete(c))) return;
    await server
      .api(`/channels/${c.id}`, { method: "DELETE" })
      .catch((e: Error) => toast(e.message));
  }

  function react(m: Message, reaction: Reaction) {
    server
      .api(`/messages/${m.id}/reactions`, {
        method: "POST",
        body: JSON.stringify({ reaction }),
      })
      .catch(() => {});
  }

  function pinMessage(m: Message, pinned: boolean) {
    server
      .api(`/messages/${m.id}/pin`, { method: pinned ? "DELETE" : "POST" })
      .catch((e: Error) => toast(e.message));
  }

  function togglePin(m: Message) {
    setActiveAction(null);
    pinMessage(
      m,
      pins.some((p) => p.id === m.id),
    );
  }

  function jumpToMessage(id: number, inThread = false) {
    if (inThread) {
      if (thread?.root.id === id) {
        flashHighlight(id);
        return;
      }
      if (!thread?.replies.some((m) => m.id === id)) {
        toast("older message not loaded");
        return;
      }
      setThreadJumpTarget({ id, seq: ++jumpSeq.current, smooth: true });
      flashHighlight(id);
      return;
    }
    if (!messages.some((m) => m.id === id)) {
      toast("older message not loaded");
      return;
    }
    setJumpTarget({ id, seq: ++jumpSeq.current, smooth: true });
    flashHighlight(id);
  }

  function startReply(m: Message, pane: boolean) {
    if (m.threadRootId || (pane && thread)) setThreadReplyTo(m);
    else setReplyTo(m);
    setActiveAction(null);
  }

  function closeThread() {
    threadReq.current++;
    pendingThreadJumpRead.current = null;
    setLoadingThread(false);
    setActiveAction(null);
    setThread(null);
    setThreadScrolledUp(null);
    setThreadReplyTo(null);
    setThreadJumpTarget(null);
    setThreadFullView(false);
    setThreadReturn(null);
  }

  function returnFromThread() {
    if (threadReturn === "threads") {
      closeThread();
      openThreads();
    } else if (threadReturn === "channel-threads") {
      closeThread();
      setShowChannelThreads(true);
    }
  }

  async function openThread(m: Message) {
    const req = ++threadReq.current;
    pendingThreadJumpRead.current = null;
    setLoadingThread(true);
    setActiveAction(null);
    setShowPins(false);
    setShowChannelThreads(false);
    if (threadRef.current?.root.id !== m.id) setThreadScrolledUp(null);
    setThreadReplyTo(null);
    setThreadJumpTarget(null);
    try {
      const data = await server.api<ThreadResponse>(`/messages/${m.id}/thread`);
      if (threadReq.current === req && selectedId.current === m.channelId) {
        setThread(data);
        setThreadFullView(false);
        setThreadReturn(null);
      }
    } catch (e) {
      if (threadReq.current === req) {
        toast(e instanceof Error ? e.message : "could not open thread");
      }
    } finally {
      if (threadReq.current === req) setLoadingThread(false);
    }
  }

  async function openChannelThread(item: ThreadItem, fullView = false) {
    const req = ++threadReq.current;
    pendingThreadJumpRead.current = null;
    setLoadingThread(true);
    setActiveAction(null);
    setShowPins(false);
    setShowChannelThreads(false);
    if (threadRef.current?.root.id !== item.message.id) setThreadScrolledUp(null);
    setThreadReplyTo(null);
    setThreadJumpTarget(null);
    try {
      const data = await server.api<ThreadResponse>(`/messages/${item.message.id}/thread`);
      if (threadReq.current === req && selectedId.current === item.message.channelId) {
        setThread(data);
        setThreadFullView(fullView);
        setThreadReturn("channel-threads");
      }
    } catch (e) {
      if (threadReq.current === req) {
        toast(e instanceof Error ? e.message : "could not open thread");
      }
    } finally {
      if (threadReq.current === req) setLoadingThread(false);
    }
  }

  function startEdit(m: Message, pane: boolean) {
    setEditing({ id: m.id, body: m.body, pane });
    setActiveAction(null);
  }

  function startEditLast() {
    const last = [...messages].reverse().find((m) => m.username === user.username);
    if (last) startEdit(last, false);
  }

  function startEditLastInThread() {
    if (!thread) return;
    const last = [...thread.replies].reverse().find((m) => m.username === user.username);
    if (last) startEdit(last, true);
  }

  async function saveEdit() {
    if (!editing) return;
    const { id } = editing;
    const body = editing.body.trim();
    setEditing(null);
    const existing = messages.find((m) => m.id === id) ?? thread?.replies.find((m) => m.id === id);
    if (!body || body === existing?.body) return;
    await server
      .api(`/messages/${id}`, { method: "PATCH", body: JSON.stringify({ body }) })
      .catch((e: Error) => toast(e.message));
  }

  function removePreview(m: Message) {
    setActiveAction(null);
    server
      .api<Message>(`/messages/${m.id}/preview`, { method: "DELETE" })
      .catch((e) => toast(e instanceof Error ? e.message : "could not remove preview"));
  }

  function collapseAll() {
    setCollapsed(
      (prev) => new Set([...prev, ...messages.filter((m) => hasMedia(m.body)).map((m) => m.id)]),
    );
    const cards = messages.filter((m) => m.preview?.kind === "card").map((m) => [m.id, true]);
    setPreviewState((prev) => ({ ...prev, ...Object.fromEntries(cards) }));
  }

  function openActions(m: Message, anchor: HTMLElement, pane: boolean) {
    setActiveAction((a) => (a?.message.id === m.id ? null : { message: m, anchor, pane }));
  }

  function deleteMessage(m: Message) {
    setActiveAction(null);
    server.api(`/messages/${m.id}`, { method: "DELETE" }).catch((e: Error) => toast(e.message));
  }

  useEffect(() => {
    try {
      const keep = Object.keys(previewState)
        .map(Number)
        .sort((a, b) => a - b)
        .slice(-previewMax);
      localStorage.setItem(
        previewKey,
        JSON.stringify(Object.fromEntries(keep.map((k) => [k, previewState[k]]))),
      );
    } catch {}
  }, [previewKey, previewState]);

  const previewCollapsed = (id: number) => previewState[id] ?? settings.collapsePreviews;

  function togglePreview(id: number) {
    setPreviewState((prev) => ({ ...prev, [id]: !(prev[id] ?? settings.collapsePreviews) }));
  }

  function toggleImages(id: number) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function logout() {
    await server.api("/logout", { method: "POST" }).catch(() => {});
    onLogout();
  }

  const shown = channels.find((c) => c.id === selected?.id) ?? selected;
  const dmPeer = shown?.type === "dm" ? users.find((u) => u.username === shown.name) : undefined;
  const inCall = selected?.type === "dm" && voice.channel?.id === selected.id;

  return (
    <EmojiContext.Provider value={emojiStore}>
      <AvatarContext.Provider value={avatarStore}>
        <div className="relative flex h-full overflow-hidden">
          {!isDesktop && sidebarOpen && (
            <div className="absolute inset-0 z-30 bg-scrim" onClick={() => setSidebarOpen(false)} />
          )}
          <div
            inert={!isDesktop && !sidebarOpen}
            className={cn(
              "z-40 shrink-0 transition-transform duration-200 md:w-64",
              "max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:w-[min(80%,18rem)]",
              !sidebarOpen && "max-md:-translate-x-full",
            )}
          >
            <Sidebar
              channels={channels.filter(
                (c) => c.type !== "dm" || !hiddenDms.includes(c.id) || Boolean(channelBadge[c.id]),
              )}
              unread={channelBadge}
              channelMentions={channelMentions}
              selected={view === "channel" ? selected : null}
              mentions={unreadMentions}
              mentionsOpen={view === "mentions"}
              threadsOpen={view === "threads"}
              searchOpen={view === "search"}
              mutedMentions={mutedMentions}
              onOpenMentions={openMentions}
              onOpenThreads={openThreads}
              onOpenSearch={openSearch}
              onToggleMute={(c, kind) => synced.toggleMute(c.id, kind)}
              users={users}
              online={online}
              username={user.username}
              status={selfStatus}
              onSetStatus={saveStatus}
              trusted={user.trusted}
              voice={voice}
              voiceRooms={voiceRooms}
              deafened={settings.deafened}
              onDeafen={(v) => update({ deafened: v })}
              openShare={openShare}
              onOpenShare={showShare}
              onSelect={open}
              onSelectUser={selectUser}
              onCloseDM={(dm) => {
                synced.setHidden(dm.id, true);
                if (selected?.id === dm.id) setSelected(firstChannel(channels));
              }}
              onCreateGroup={createGroup}
              onAddMember={addMember}
              onLeaveGroup={leaveGroup}
              onCreateChannel={createChannel}
              onDeleteChannel={deleteChannel}
              serverLabel={serverLabel}
              settingsScope={settingsScope}
              settingsOpen={view === "settings"}
              showVoiceBar={isDesktop}
              onOpenSettings={() => {
                setView("settings");
                if (!isDesktop) setSidebarOpen(false);
              }}
              onOpenProfile={openProfileSettings}
              onLogout={logout}
            />
          </div>

          <main className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-12 min-w-0 shrink-0 items-center gap-1.5 overflow-hidden border-b border-line px-2 md:px-3">
              <IconButton
                label={sidebarOpen ? "close navigation" : "open navigation"}
                className="shrink-0 md:hidden"
                onClick={() => setSidebarOpen((v) => !v)}
              >
                <Menu />
              </IconButton>
              {view === "settings" ? (
                <>
                  {settingsScope === "server" ? (
                    <SlidersHorizontal size={16} className="shrink-0 text-faint" />
                  ) : (
                    <SettingsIcon size={16} className="shrink-0 text-faint" />
                  )}
                  <span className="min-w-0 truncate text-sm font-medium">
                    {settingsScope === "server" ? "server settings" : "settings"}
                  </span>
                </>
              ) : view === "mentions" ? (
                <>
                  <Bell size={16} className="shrink-0 text-faint" />
                  <span className="min-w-0 truncate text-sm font-medium">mentions</span>
                </>
              ) : view === "threads" ? (
                <>
                  <MessageSquare size={16} className="shrink-0 text-faint" />
                  <span className="min-w-0 truncate text-sm font-medium">threads</span>
                </>
              ) : view === "search" ? (
                <>
                  <SearchIcon size={16} className="shrink-0 text-faint" />
                  <span className="min-w-0 truncate text-sm font-medium">search</span>
                </>
              ) : showingShare && share ? (
                <>
                  <ScreenShare size={16} className="shrink-0 text-faint" />
                  <span className="min-w-0 truncate text-sm font-medium">
                    {share.self ? "your screen" : `${share.name}'s screen`}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-auto shrink-0"
                    onClick={() => setOpenShare(null)}
                  >
                    close
                  </Button>
                </>
              ) : (
                <>
                  {shown &&
                    (shown.type === "dm" ? (
                      settings.showAvatars ? (
                        <UserAvatar username={shown.name} userId={dmPeer?.id} size={20} />
                      ) : (
                        <AtSign size={16} className="shrink-0 text-faint" />
                      )
                    ) : shown.type === "group" ? (
                      <Users size={16} className="shrink-0 text-faint" />
                    ) : (
                      <Hash size={16} className="shrink-0 text-faint" />
                    ))}
                  <span className="min-w-0 truncate text-sm font-medium">{shown?.name}</span>
                  {shown && (shown.type === "text" || shown.type === "group") && shown.topic && (
                    <>
                      <span className="h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
                      <TopicEditor channel={shown} onSave={(t) => saveTopic(shown.id, t)} inline />
                    </>
                  )}
                  {dmPeer?.status && (
                    <>
                      <span className="h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
                      <span
                        className="min-w-0 truncate text-xs text-muted"
                        title={formatEmojiPlain(dmPeer.status)}
                      >
                        <EmojiText text={dmPeer.status} />
                      </span>
                    </>
                  )}
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    {shown && (shown.type === "text" || shown.type === "group") && !shown.topic && (
                      <TopicEditor channel={shown} onSave={(t) => saveTopic(shown.id, t)} />
                    )}
                    {isChat(selected) && shown && (
                      <IconButton
                        label={showChannelThreads ? "hide channel threads" : "show channel threads"}
                        variant={showChannelThreads ? "secondary" : "ghost"}
                        size="sm"
                        onClick={() => {
                          const next = !showChannelThreads;
                          setShowChannelThreads(next);
                          if (next) {
                            setShowPins(false);
                            closeThread();
                          }
                        }}
                      >
                        <MessageSquare />
                      </IconButton>
                    )}
                    {pins.length > 0 && (
                      <IconButton
                        label={showPins ? "hide pinned messages" : "show pinned messages"}
                        variant={showPins ? "secondary" : "ghost"}
                        size="sm"
                        onClick={() => {
                          setShowPins((v) => !v);
                          setShowChannelThreads(false);
                          closeThread();
                        }}
                      >
                        <Pin />
                      </IconButton>
                    )}
                    {selected?.type === "dm" && (
                      <IconButton
                        label={
                          inCall
                            ? "leave call"
                            : ringing === selected.id
                              ? "answer call"
                              : "start video call"
                        }
                        variant={inCall ? "danger" : ringing === selected.id ? "primary" : "ghost"}
                        size="sm"
                        onClick={() => (inCall ? voice.leave() : startCall(selected))}
                      >
                        {inCall ? <PhoneOff /> : <Video />}
                      </IconButton>
                    )}
                    {user.trusted && selected?.type === "text" && !selected.permanent && (
                      <MenuPrimitive
                        trigger={
                          <IconButton label="channel actions" size="sm">
                            <MoreHorizontal />
                          </IconButton>
                        }
                      >
                        <MenuItem
                          danger
                          onSelect={() => {
                            void deleteChannel(selected);
                          }}
                        >
                          <Trash2 size={14} /> delete channel
                        </MenuItem>
                      </MenuPrimitive>
                    )}
                  </div>
                </>
              )}
              {server.enableBuildReload && pendingBuild && (
                <Button
                  variant="secondary"
                  size="sm"
                  className={cn(
                    "shrink-0 border-accent text-accent",
                    (view === "settings" ||
                      view === "mentions" ||
                      view === "threads" ||
                      view === "search") &&
                      "ml-auto",
                  )}
                  onClick={() => triggerReload(pendingBuild)}
                >
                  <RotateCw size={13} aria-hidden="true" /> update ready
                </Button>
              )}
              {!connected && (
                <span
                  className={cn(
                    "shrink-0 pr-1 text-xs text-faint",
                    (view === "settings" ||
                      view === "mentions" ||
                      view === "threads" ||
                      view === "search") &&
                      !(server.enableBuildReload && pendingBuild) &&
                      "ml-auto",
                  )}
                >
                  reconnecting…
                </span>
              )}
            </header>

            {view === "settings" ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <SettingsView
                  settings={settings}
                  update={update}
                  voice={voice}
                  theme={theme}
                  trusted={user.trusted}
                  username={user.username}
                  avatar={selfAvatar}
                  onAvatarChange={handleAvatarChange}
                  scope={settingsScope}
                  active={active}
                />
              </div>
            ) : view === "mentions" ? (
              <MentionsView
                mentions={mentions.mentions.map((n) => ({
                  ...n,
                  unread: n.unread && !mentionMuted(mutedMentions, n.channel.id, n.kind),
                }))}
                hasMore={mentions.hasMore}
                collapsed={collapsed}
                onToggleImages={toggleImages}
                onLoadOlder={mentions.loadOlder}
                onOpen={openMention}
              />
            ) : view === "threads" ? (
              <ThreadsView
                channelId={threads.channelId}
                onChannelChange={threads.setChannelId}
                threads={threads.threads}
                hasMore={threads.hasMore}
                loading={threads.loading}
                loadingMore={threads.loadingMore}
                channels={channels}
                collapsed={collapsed}
                onToggleImages={toggleImages}
                onLoadOlder={threads.loadOlder}
                onOpen={openThreadItem}
              />
            ) : view === "search" ? (
              <SearchView
                query={search.query}
                onQueryChange={search.setQuery}
                channelId={search.channelId}
                onChannelChange={search.setChannelId}
                author={search.author}
                onAuthorChange={search.setAuthor}
                results={search.results}
                hasMore={search.hasMore}
                loading={search.loading}
                loadingMore={search.loadingMore}
                searched={search.searched}
                hasFilter={search.hasFilter}
                channels={channels}
                users={users}
                collapsed={collapsed}
                onToggleImages={toggleImages}
                onSubmit={search.submit}
                onClear={search.clear}
                onLoadOlder={search.loadOlder}
                onOpen={openSearchResult}
                active={active}
              />
            ) : showingShare && share ? (
              <ScreenShareView track={share.track} />
            ) : isChat(selected) && shown ? (
              <div className="relative flex min-h-0 flex-1">
                <div
                  className={cn(
                    "flex min-w-0 flex-1 flex-col",
                    thread && threadFullView && "hidden",
                  )}
                >
                  {inCall && <CallView voice={voice} className="flex-[3]" />}
                  <div
                    className={cn(
                      "flex min-h-0 flex-1 flex-col",
                      inCall && "flex-[1] border-t border-line",
                    )}
                  >
                    <MessageList
                      key={listKey}
                      onStickChange={(atBottom) => setScrolledUp(atBottom ? null : listKey)}
                      messages={messages}
                      hasMore={hasMore}
                      loadingOlder={loadingOlder}
                      hasNewer={hasNewer}
                      loadingNewer={loadingNewer}
                      username={user.username}
                      mutedMentions={groupMentions.filter((kind) =>
                        mentionMuted(mutedMentions, selected.id, kind),
                      )}
                      collapsed={collapsed}
                      previewCollapsed={previewCollapsed}
                      hidePreviews={settings.hidePreviews}
                      onTogglePreview={togglePreview}
                      editing={editing?.pane ? null : editing}
                      activeId={activeAction?.message.id ?? null}
                      highlightedId={highlightedId}
                      jumpTarget={jumpTarget}
                      onSelect={(m, anchor) => openActions(m, anchor, false)}
                      onReact={react}
                      onJumpTo={(id) => jumpToMessage(id, false)}
                      onOpenThread={openThread}
                      onLoadOlder={loadOlder}
                      onLoadNewer={loadNewer}
                      onToggleImages={toggleImages}
                      onEditBody={(body) => setEditing((e) => (e ? { ...e, body } : e))}
                      onCancelEdit={() => setEditing(null)}
                      onSaveEdit={saveEdit}
                    />
                    {hasNewer && (
                      <div className="flex justify-center border-t border-line bg-surface/80 px-3 py-1">
                        <Button variant="ghost" size="sm" onClick={jumpToLatest}>
                          jump to latest
                        </Button>
                      </div>
                    )}
                    <div
                      className="h-5 shrink-0 truncate px-3 text-xs text-faint md:px-4"
                      aria-live="polite"
                    >
                      {settings.typingIndicator &&
                        typingLabel(Object.keys(typing[selected.id] ?? {}).sort())}
                    </div>
                    <Composer
                      key={shown.id}
                      drafts={drafts}
                      channel={shown}
                      users={users}
                      replyTo={replyTo}
                      onCancelReply={() => setReplyTo(null)}
                      onEditLast={startEditLast}
                      onTyping={sendTyping}
                      onCollapse={collapseAll}
                      onBusyChange={setMainBusy}
                      onSent={hasNewer || scrolledUp === listKey ? jumpToLatest : undefined}
                      active={active}
                    />
                  </div>
                </div>
                {activeAction && !editing && (
                  <MessageActions
                    message={activeAction.message}
                    anchor={activeAction.anchor}
                    own={activeAction.message.username === user.username}
                    pinned={pins.some((p) => p.id === activeAction.message.id)}
                    onReact={(r) => react(activeAction.message, r)}
                    onReply={() => startReply(activeAction.message, activeAction.pane)}
                    onThread={
                      !activeAction.message.threadRootId
                        ? () => openThread(activeAction.message)
                        : undefined
                    }
                    onPin={() => togglePin(activeAction.message)}
                    onEdit={() => startEdit(activeAction.message, activeAction.pane)}
                    onDelete={() => deleteMessage(activeAction.message)}
                    onRemovePreview={() => removePreview(activeAction.message)}
                    onClose={() => setActiveAction(null)}
                  />
                )}
                {thread && (
                  <ThreadPane
                    drafts={drafts}
                    channel={shown}
                    root={thread.root}
                    replies={thread.replies}
                    users={users}
                    username={user.username}
                    mutedMentions={groupMentions.filter((kind) =>
                      mentionMuted(mutedMentions, selected.id, kind),
                    )}
                    collapsed={collapsed}
                    previewCollapsed={previewCollapsed}
                    hidePreviews={settings.hidePreviews}
                    editing={editing?.pane ? editing : null}
                    replyTo={threadReplyTo}
                    activeId={activeAction?.message.id ?? null}
                    highlightedId={highlightedId}
                    jumpTarget={threadJumpTarget}
                    fullView={threadFullView}
                    width={threadWidth}
                    onWidthChange={setThreadWidth}
                    onWidthCommit={(w) => {
                      setThreadWidth(w);
                      saveThreadWidth(w, threadWidthKey);
                    }}
                    onToggleFullView={() => {
                      setActiveAction(null);
                      setThreadFullView((v) => !v);
                    }}
                    onBack={threadReturn ? returnFromThread : undefined}
                    backLabel={
                      threadReturn === "threads" ? "back to all threads" : "back to channel threads"
                    }
                    onSelect={(m, anchor) => openActions(m, anchor, true)}
                    onReact={react}
                    onJumpTo={(id) => jumpToMessage(id, true)}
                    onCancelReply={() => setThreadReplyTo(null)}
                    onToggleImages={toggleImages}
                    onTogglePreview={togglePreview}
                    onEditBody={(body) => setEditing((e) => (e ? { ...e, body } : e))}
                    onCancelEdit={() => setEditing(null)}
                    onSaveEdit={saveEdit}
                    onEditLast={startEditLastInThread}
                    onCollapse={collapseAll}
                    onTyping={sendTyping}
                    onBusyChange={setThreadBusy}
                    onStickChange={(atBottom) =>
                      setThreadScrolledUp(atBottom ? null : thread.root.id)
                    }
                    onClose={closeThread}
                    active={active}
                  />
                )}
                {!thread && showChannelThreads && (
                  <ChannelThreadsPane
                    threads={channelThreads.threads}
                    hasMore={channelThreads.hasMore}
                    loading={channelThreads.loading}
                    loadingMore={channelThreads.loadingMore}
                    collapsed={collapsed}
                    width={threadWidth}
                    onWidthChange={setThreadWidth}
                    onWidthCommit={(w) => {
                      setThreadWidth(w);
                      saveThreadWidth(w, threadWidthKey);
                    }}
                    onToggleImages={toggleImages}
                    onLoadOlder={channelThreads.loadOlder}
                    onOpen={openChannelThread}
                    onClose={() => setShowChannelThreads(false)}
                  />
                )}
                {showPins && pins.length > 0 && (
                  <aside
                    aria-label="Pinned messages"
                    className="flex w-full shrink-0 flex-col border-l border-line bg-surface max-lg:absolute max-lg:inset-0 max-lg:z-20 max-lg:shadow-xl lg:static lg:w-72"
                  >
                    <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line px-2 md:px-3">
                      <Pin size={16} className="text-faint" />
                      <span className="truncate text-sm font-medium">pinned</span>
                      <IconButton
                        label="close pinned messages"
                        size="sm"
                        className="ml-auto"
                        onClick={() => setShowPins(false)}
                      >
                        <X />
                      </IconButton>
                    </div>
                    <MessageList
                      messages={pins}
                      avatarStyle="inline"
                      hasMore={false}
                      loadingOlder={false}
                      username={user.username}
                      mutedMentions={groupMentions.filter((kind) =>
                        mentionMuted(mutedMentions, selected.id, kind),
                      )}
                      collapsed={collapsed}
                      previewCollapsed={previewCollapsed}
                      hidePreviews={settings.hidePreviews}
                      editing={editing?.pane ? editing : null}
                      activeId={activeAction?.message.id ?? null}
                      onSelect={(m, anchor) => openActions(m, anchor, true)}
                      onReact={react}
                      onLoadOlder={() => {}}
                      onToggleImages={toggleImages}
                      onTogglePreview={togglePreview}
                      onEditBody={(body) => setEditing((e) => (e ? { ...e, body } : e))}
                      onCancelEdit={() => setEditing(null)}
                      onSaveEdit={saveEdit}
                    />
                  </aside>
                )}
              </div>
            ) : (
              <Centered>select a channel</Centered>
            )}

            {!isDesktop && voice.channel && (
              <div className="shrink-0 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
                <VoiceBar
                  voice={voice}
                  self={user.username}
                  deafened={settings.deafened}
                  onDeafen={(v) => update({ deafened: v })}
                  openShare={openShare}
                  onOpenShare={showShare}
                  occupants={voiceRooms[String(voice.channel.id)] ?? []}
                />
              </div>
            )}
          </main>
        </div>
        <AlertDialog controller={confirmDelete.controller}>
          <AlertDialogBackdrop className="dialog-backdrop" />
          <AlertDialogContent<Channel> className="dialog-panel space-y-4">
            {(state) => (
              <>
                <div className="space-y-1.5">
                  <AlertDialogTitle className="text-sm font-semibold">
                    delete #{state.payload?.name}?
                  </AlertDialogTitle>
                  <AlertDialogDescription className="text-xs text-muted">
                    this deletes the channel and all its messages.
                  </AlertDialogDescription>
                </div>
                <div className="flex justify-end gap-2">
                  <AlertDialogClose render={<Button variant="secondary" size="sm" />}>
                    cancel
                  </AlertDialogClose>
                  <AlertDialogClose value="confirm" render={<Button variant="danger" size="sm" />}>
                    delete
                  </AlertDialogClose>
                </div>
              </>
            )}
          </AlertDialogContent>
        </AlertDialog>
      </AvatarContext.Provider>
    </EmojiContext.Provider>
  );
}

function TopicEditor({
  channel,
  onSave,
  inline,
}: {
  channel: Channel;
  onSave: (topic: string) => Promise<void>;
  inline?: boolean;
}) {
  const active = useServerActive();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(channel.topic ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);

  async function submit(next: string) {
    setSaving(true);
    try {
      await onSave(next);
      setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setDraft(channel.topic ?? "");
      }}
    >
      <PopoverTrigger
        render={
          inline ? (
            <button
              type="button"
              aria-label="edit channel topic"
              title={channel.topic}
              className="min-w-0 truncate rounded px-1.5 py-0.5 text-left text-xs text-muted transition-colors hover:bg-raised hover:text-fg"
            >
              {channel.topic}
            </button>
          ) : (
            <IconButton label="set channel topic" size="sm">
              <Pencil size={14} aria-hidden="true" />
            </IconButton>
          )
        }
      />
      <PopoverContent
        align={inline ? "start" : "end"}
        sideOffset={6}
        aria-label="channel topic"
        className="w-80 max-w-[calc(100vw-2rem)] p-3"
      >
        <form
          className="space-y-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(draft);
          }}
        >
          <div className="flex items-center justify-between text-xs text-faint">
            <span>channel topic</span>
            <span className="font-mono tabular-nums">{draft.trim().length}/256</span>
          </div>
          {channel.topic && (
            <p className="rounded bg-surface px-2 py-1.5 text-xs break-words text-fg">
              {channel.topic}
            </p>
          )}
          <TextInput
            autoFocus
            maxLength={256}
            value={draft}
            placeholder="what is this channel for?"
            aria-label="channel topic"
            onValueChange={setDraft}
          />
          <div className="flex items-center justify-end gap-1.5">
            {channel.topic && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={() => void submit("")}
              >
                clear
              </Button>
            )}
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              save
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
