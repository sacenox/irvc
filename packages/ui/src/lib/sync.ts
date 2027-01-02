import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MutedMentions } from "./mentions";
import { useAppSettings, useAppTheme } from "./prefs";
import { useServer, type ServerClient } from "./server";
import { defaultSettings, normalizeSettings, type Settings } from "./settings";
import type { ThemePrefs } from "./theme";
import { toast } from "./toast";
import type { ChannelPrefs, GroupMention, UserPrefs } from "./types";

const syncedKeys = [
  "font",
  "monoFont",
  "fontSize",
  "typingIndicator",
  "hidePreviews",
  "collapsePreviews",
  "showCustomEmojis",
  "emojiAutocomplete",
  "showAvatars",
  "joinSound",
  "ringSound",
] as const;

type SyncedKey = (typeof syncedKeys)[number];

export type SyncedSettings = Partial<Pick<Settings, SyncedKey> & { theme: ThemePrefs }>;

const allKeys = [...syncedKeys, "theme"] as const;

const stable = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

const same = (a: unknown, b: unknown) => stable(a) === stable(b);

function pick(settings: SyncedSettings, keys: readonly (keyof SyncedSettings)[]): SyncedSettings {
  return Object.fromEntries(keys.map((k) => [k, settings[k]]));
}

const pushDelay = 300;

function useSettingsSync(userId: number) {
  const server = useServer();
  const { settings, update } = useAppSettings();
  const theme = useAppTheme();
  const local = useRef<SyncedSettings>({});
  local.current = {
    ...pick(settings, syncedKeys),
    theme: theme.chosen ? theme.prefs : undefined,
  };
  const confirmed = useRef<SyncedSettings>(local.current);
  const sent = useRef<SyncedSettings | null>(null);
  const ready = useRef(false);
  const replaceTheme = theme.replace;
  const resetTheme = theme.reset;

  const receive = useCallback(
    (remote: SyncedSettings) => {
      const base = { ...confirmed.current, ...sent.current };
      const taken = allKeys.filter(
        (k) =>
          remote[k] !== undefined &&
          !(sent.current && k in sent.current) &&
          same(local.current[k], base[k]) &&
          !same(local.current[k], remote[k]),
      );
      confirmed.current = { ...confirmed.current, ...remote };
      if (taken.length === 0) return;
      const next = pick(remote, taken);
      local.current = { ...local.current, ...next };
      const { theme: nextTheme, ...rest } = next;
      if (nextTheme) replaceTheme(nextTheme);
      update((prev) => normalizeSettings({ ...prev, ...rest }));
    },
    [update, replaceTheme],
  );

  const flush = useCallback(() => {
    if (!ready.current || sent.current) return;
    const dirty = allKeys.filter(
      (k) => local.current[k] !== undefined && !same(local.current[k], confirmed.current[k]),
    );
    if (dirty.length === 0) return;
    const patch = pick(local.current, dirty);
    sent.current = patch;
    server
      .api<UserPrefs>("/settings", { method: "PATCH", body: JSON.stringify(patch) })
      .then((res) => {
        confirmed.current = { ...confirmed.current, ...patch };
        sent.current = null;
        receive(res.settings ?? {});
        flush();
      })
      .catch((e: Error) => {
        sent.current = null;
        toast(`settings not synced: ${e.message}`);
      });
  }, [server, receive]);

  useEffect(() => {
    if (!server.syncAppPrefs) return;
    const id = window.setTimeout(flush, pushDelay);
    return () => window.clearTimeout(id);
  }, [server, settings, theme.prefs, theme.chosen, flush]);

  const customised = useCallback(
    (): SyncedSettings => ({
      ...pick(
        local.current,
        syncedKeys.filter((k) => !same(local.current[k], defaultSettings[k])),
      ),
      theme: local.current.theme,
    }),
    [],
  );

  const claimCache = useCallback(() => {
    const ownerKey = server.storageKey("settingsOwner");
    const owner = localStorage.getItem(ownerKey);
    localStorage.setItem(ownerKey, String(userId));
    if (owner === null || owner === String(userId)) return;
    const defaults = pick(defaultSettings, syncedKeys);
    local.current = { ...defaults, theme: undefined };
    confirmed.current = local.current;
    update(defaults);
    resetTheme();
  }, [server, userId, update, resetTheme]);

  const hydrate = useCallback(
    (remote: SyncedSettings) => {
      receive(remote);
      ready.current = true;
      flush();
    },
    [receive, flush],
  );

  return { claimCache, customised, receive, hydrate };
}

function readStored(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

const storedIds = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((n): n is number => typeof n === "number") : [];

function storedChannelPrefs(server: ServerClient): ChannelPrefs[] {
  const muted = (readStored(server.storageKey("mutedMentions")) ?? {}) as Partial<
    Record<GroupMention, unknown>
  >;
  const everyone = storedIds(muted.everyone);
  const here = storedIds(muted.here);
  const hidden = storedIds(readStored(server.storageKey("hiddenDms")));
  return [...new Set([...everyone, ...here, ...hidden])].map((channelId) => ({
    channelId,
    muteEveryone: everyone.includes(channelId),
    muteHere: here.includes(channelId),
    hidden: hidden.includes(channelId),
  }));
}

function removeStoredChannelPrefs(server: ServerClient) {
  localStorage.removeItem(server.storageKey("mutedMentions"));
  localStorage.removeItem(server.storageKey("hiddenDms"));
}

const muteField = { everyone: "muteEveryone", here: "muteHere" } as const;

export function useSyncedPrefs(userId: number) {
  const server = useServer();
  const { claimCache, customised, receive, hydrate } = useSettingsSync(userId);
  const [channels, setChannels] = useState<ChannelPrefs[]>([]);
  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  const patchSeq = useRef(0);

  const apply = useCallback(
    (prefs: UserPrefs) => {
      setChannels(prefs.channels);
      if (server.syncAppPrefs) receive(prefs.settings ?? {});
    },
    [server, receive],
  );

  const load = useCallback(async (): Promise<ChannelPrefs[]> => {
    if (server.syncAppPrefs) claimCache();
    try {
      let prefs = await server.api<UserPrefs>("/settings");
      const settings = server.syncAppPrefs && !prefs.settings ? customised() : {};
      const imported = prefs.channels.length === 0 ? storedChannelPrefs(server) : [];
      if (Object.values(settings).some((v) => v !== undefined) || imported.length > 0) {
        prefs = await server.api<UserPrefs>("/settings/import", {
          method: "POST",
          body: JSON.stringify({ settings, channels: imported }),
        });
      }
      removeStoredChannelPrefs(server);
      setChannels(prefs.channels);
      if (server.syncAppPrefs) hydrate(prefs.settings ?? {});
      return prefs.channels;
    } catch (e) {
      toast(`settings not loaded: ${(e as Error).message}`);
      return channelsRef.current;
    }
  }, [server, claimCache, customised, hydrate]);

  const patchChannel = useCallback(
    (channelId: number, patch: Partial<Omit<ChannelPrefs, "channelId">>) => {
      const all = channelsRef.current;
      const current = all.find((c) => c.channelId === channelId) ?? {
        channelId,
        muteEveryone: false,
        muteHere: false,
        hidden: false,
      };
      channelsRef.current = [
        ...all.filter((c) => c.channelId !== channelId),
        { ...current, ...patch },
      ];
      setChannels(channelsRef.current);
      const seq = ++patchSeq.current;
      server
        .api<UserPrefs>(`/channels/${channelId}/prefs`, {
          method: "PATCH",
          body: JSON.stringify(patch),
        })
        .then((prefs) => {
          if (seq === patchSeq.current) setChannels(prefs.channels);
        })
        .catch((e: Error) => {
          toast(`preference not saved: ${e.message}`);
          void load();
        });
    },
    [server, load],
  );

  const toggleMute = useCallback(
    (channelId: number, kind: GroupMention) => {
      const field = muteField[kind];
      const muted = channelsRef.current.find((c) => c.channelId === channelId)?.[field] ?? false;
      patchChannel(channelId, { [field]: !muted });
    },
    [patchChannel],
  );

  const setHidden = useCallback(
    (channelId: number, hidden: boolean) => {
      const current = channelsRef.current.find((c) => c.channelId === channelId)?.hidden ?? false;
      if (current !== hidden) patchChannel(channelId, { hidden });
    },
    [patchChannel],
  );

  const mutedMentions = useMemo<MutedMentions>(
    () => ({
      everyone: channels.filter((c) => c.muteEveryone).map((c) => c.channelId),
      here: channels.filter((c) => c.muteHere).map((c) => c.channelId),
    }),
    [channels],
  );
  const hiddenDms = useMemo(
    () => channels.filter((c) => c.hidden).map((c) => c.channelId),
    [channels],
  );

  return { load, apply, mutedMentions, hiddenDms, toggleMute, setHidden };
}
