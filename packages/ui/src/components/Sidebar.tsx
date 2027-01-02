import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  AtSign,
  Bell,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Hash,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Search,
  Settings as SettingsIcon,
  SlidersHorizontal,
  Smile,
  Trash2,
  UserPlus,
  Users,
  Volume2,
  X,
} from "lucide-react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { cn } from "cn";
import {
  Button,
  Dot,
  IconButton,
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TextInput,
  VoiceMarks,
} from "../ui";
import { byName } from "../lib/channels";
import { UserAvatar, useAvatars } from "../lib/avatars";
import {
  EmojiText,
  emojiToken,
  formatEmojiPlain,
  hasEmojiShortcode,
  searchEmojis,
  useEmojis,
  type EmojiItem,
} from "../lib/emoji";
import { groupMentions } from "../lib/mentions";
import { useServer, useServerActive } from "../lib/server";
import { toast, toastInfo } from "../lib/toast";
import {
  applyTriggerReplacement,
  findActiveTrigger,
  isDismissedMatch,
  type DismissedTrigger,
  type TriggerRule,
} from "../lib/trigger";
import type { Channel, GroupMention, UserSummary, VoiceOccupant } from "../lib/types";
import type { Voice } from "../lib/voice";
import AutocompleteStrip, { type AutocompleteOption } from "./AutocompleteStrip";
import EmojiPicker from "./EmojiPicker";
import VoiceBar from "./VoiceBar";
import { userColor } from "../lib/scheme";

interface Props {
  channels: Channel[];
  unread: Record<number, number>;
  channelMentions?: Record<number, number>;
  selected: Channel | null;
  mentions: number;
  mentionsOpen: boolean;
  threadsOpen: boolean;
  searchOpen: boolean;
  mutedMentions: Record<GroupMention, number[]>;
  onOpenMentions: () => void;
  onOpenThreads: () => void;
  onOpenSearch: () => void;
  onToggleMute: (c: Channel, kind: GroupMention) => void;
  users: UserSummary[];
  online: Set<string>;
  username: string;
  status: string;
  onSetStatus: (status: string) => Promise<void>;
  trusted: boolean;
  voice: Voice;
  voiceRooms: Record<string, VoiceOccupant[]>;
  deafened: boolean;
  onDeafen: (value: boolean) => void;
  openShare: string | null;
  onOpenShare: (id: string) => void;
  onSelect: (c: Channel) => void;
  onSelectUser: (u: UserSummary) => void;
  onCloseDM: (c: Channel) => void;
  onCreateGroup: (userIds: number[]) => void;
  onAddMember: (c: Channel, u: UserSummary) => void;
  onLeaveGroup: (c: Channel) => void;
  onCreateChannel: (type: "text" | "voice", name: string) => Promise<void>;
  onDeleteChannel: (c: Channel) => void;
  serverLabel?: string;
  settingsScope?: "all" | "server";
  settingsOpen?: boolean;
  showVoiceBar?: boolean;
  onOpenSettings: () => void;
  onOpenProfile?: () => void;
  onLogout: () => void;
}

export default function Sidebar({
  channels,
  unread,
  channelMentions,
  selected,
  mentions,
  mentionsOpen,
  threadsOpen,
  searchOpen,
  mutedMentions,
  onOpenMentions,
  onOpenThreads,
  onOpenSearch,
  onToggleMute,
  users,
  online,
  username,
  status,
  onSetStatus,
  trusted,
  voice,
  voiceRooms,
  deafened,
  onDeafen,
  openShare,
  onOpenShare,
  onSelect,
  onSelectUser,
  onCloseDM,
  onCreateGroup,
  onAddMember,
  onLeaveGroup,
  onCreateChannel,
  onDeleteChannel,
  serverLabel,
  settingsScope = "all",
  settingsOpen = false,
  showVoiceBar = true,
  onOpenSettings,
  onOpenProfile,
  onLogout,
}: Props) {
  const server = useServer();
  const active = useServerActive();
  const { enabled: showAvatars } = useAvatars();
  const [creating, setCreating] = useState<"text" | "voice" | null>(null);
  const [showUsers, setShowUsers] = useState(true);
  const [statusOpen, setStatusOpen] = useState(false);
  const statusTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!active) setStatusOpen(false);
  }, [active]);

  const texts = channels.filter((c) => c.type === "text").sort(byName);
  const voices = channels.filter((c) => c.type === "voice").sort(byName);
  const dms = channels.filter((c) => c.type === "dm" || c.type === "group").sort(byName);
  const others = users.filter((u) => u.username !== username);

  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-r border-line bg-surface">
      <div className="flex h-12 shrink-0 items-center px-4 text-sm font-semibold tracking-wide text-accent">
        {serverLabel ? (
          <span className="min-w-0 truncate" title={server.origin || serverLabel}>
            {serverLabel}
          </span>
        ) : (
          "irvc"
        )}
      </div>

      <nav className="min-h-0 flex-1 space-y-5 overflow-y-auto px-2 pb-2">
        <div className="space-y-0.5">
          <ChannelRow
            icon={<Bell size={14} />}
            name="mentions"
            badge={mentions}
            active={mentionsOpen}
            onSelect={onOpenMentions}
          />
          <ChannelRow
            icon={<MessageSquare size={14} />}
            name="threads"
            active={threadsOpen}
            onSelect={onOpenThreads}
          />
          <ChannelRow
            icon={<Search size={14} />}
            name="search"
            active={searchOpen}
            onSelect={onOpenSearch}
          />
        </div>

        <Group label="Text" onAdd={trusted ? () => setCreating("text") : undefined}>
          {texts.map((c) => (
            <ChannelRow
              key={c.id}
              icon={<Hash size={14} />}
              name={c.name}
              badge={unread[c.id]}
              mentionCount={channelMentions?.[c.id]}
              active={selected?.id === c.id}
              onSelect={() => onSelect(c)}
              actions={
                <>
                  <MuteItems channel={c} muted={mutedMentions} onToggle={onToggleMute} />
                  {!c.permanent && trusted && (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        onSelect={() => {
                          void onDeleteChannel(c);
                        }}
                        danger
                      >
                        <Trash2 size={14} /> delete channel
                      </MenuItem>
                    </>
                  )}
                </>
              }
            />
          ))}
          {creating === "text" && (
            <NewChannel
              onCancel={() => setCreating(null)}
              onSubmit={async (name) => {
                await onCreateChannel("text", name);
                setCreating(null);
              }}
            />
          )}
        </Group>

        <Group label="Voice" onAdd={trusted ? () => setCreating("voice") : undefined}>
          {voices.map((c) => (
            <VoiceRow
              key={c.id}
              channel={c}
              voice={voice}
              occupants={voiceRooms[String(c.id)] ?? []}
              self={username}
              deafened={deafened}
              onDeafen={onDeafen}
              openShare={openShare}
              onOpenShare={onOpenShare}
              showVoiceBar={showVoiceBar}
              onDelete={trusted ? () => onDeleteChannel(c) : undefined}
            />
          ))}
          {creating === "voice" && (
            <NewChannel
              onCancel={() => setCreating(null)}
              onSubmit={async (name) => {
                await onCreateChannel("voice", name);
                setCreating(null);
              }}
            />
          )}
        </Group>

        <Group
          label="Direct messages"
          action={<NewGroup users={others} onCreate={onCreateGroup} />}
        >
          {dms.map((c) => (
            <ChannelRow
              key={c.id}
              icon={
                c.type === "group" ? (
                  <Users size={14} />
                ) : showAvatars ? (
                  <UserAvatar username={c.name} size={20} />
                ) : (
                  <AtSign size={14} />
                )
              }
              name={c.name}
              badge={unread[c.id]}
              mentionCount={channelMentions?.[c.id]}
              active={selected?.id === c.id}
              onSelect={() => onSelect(c)}
              actions={
                c.type === "group" ? (
                  <>
                    <MuteItems channel={c} muted={mutedMentions} onToggle={onToggleMute} />
                    <MenuSeparator />
                    <GroupActions
                      channel={c}
                      users={users}
                      onAdd={(u) => onAddMember(c, u)}
                      onLeave={() => onLeaveGroup(c)}
                    />
                  </>
                ) : (
                  <MenuItem onSelect={() => onCloseDM(c)}>close</MenuItem>
                )
              }
            />
          ))}
        </Group>

        <Collapsible open={showUsers} onOpenChange={setShowUsers} className="space-y-0.5">
          <div className="flex h-8 items-center justify-between pl-2">
            <CollapsibleTrigger className="section-label flex items-center gap-1 px-0 hover:text-muted">
              {showUsers ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              People
            </CollapsibleTrigger>
          </div>
          <CollapsiblePanel>
            <UserList users={users} online={online} onSelectUser={onSelectUser} />
          </CollapsiblePanel>
        </Collapsible>
      </nav>

      <div className="flex max-h-[calc(100%-3.5rem)] shrink-0 flex-col px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:pb-2">
        <div className="min-h-0 overflow-y-auto">
          {showVoiceBar && voice.channel?.type === "dm" && (
            <VoiceBar
              voice={voice}
              self={username}
              deafened={deafened}
              onDeafen={onDeafen}
              openShare={openShare}
              onOpenShare={onOpenShare}
              occupants={voiceRooms[String(voice.channel.id)] ?? []}
              className="mb-2"
            />
          )}
          {statusOpen && (
            <StatusDrawer
              status={status}
              onSave={onSetStatus}
              onClose={(focusTrigger) => {
                setStatusOpen(false);
                if (focusTrigger) {
                  requestAnimationFrame(() => statusTriggerRef.current?.focus());
                }
              }}
            />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 rounded-md px-1 py-1">
          {showAvatars && (
            <button
              type="button"
              aria-label="edit profile avatar"
              title="edit profile avatar"
              onClick={onOpenProfile ?? onOpenSettings}
              className="inline-flex shrink-0 items-center justify-center rounded p-0.5 transition-colors hover:bg-raised"
            >
              <UserAvatar username={username} size={20} />
            </button>
          )}
          <button
            ref={statusTriggerRef}
            type="button"
            aria-label="set status"
            aria-expanded={statusOpen}
            title={status ? `${username}: ${formatEmojiPlain(status)}` : "set status"}
            onClick={() => setStatusOpen((v) => !v)}
            className={cn(
              "flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-raised",
              statusOpen && "bg-raised",
            )}
          >
            {!showAvatars && <Dot on />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-fg">{username}</span>
              <span className={cn("block truncate text-xs", status ? "text-muted" : "text-faint")}>
                {status ? <EmojiText text={status} /> : "set status"}
              </span>
            </span>
          </button>
          <InviteButton />
          <IconButton
            label={settingsScope === "server" ? "server settings" : "settings"}
            variant={settingsOpen ? "secondary" : "ghost"}
            size="sm"
            onClick={onOpenSettings}
          >
            {settingsScope === "server" ? <SlidersHorizontal /> : <SettingsIcon />}
          </IconButton>
          <IconButton label="log out" size="sm" onClick={onLogout}>
            <LogOut />
          </IconButton>
        </div>
      </div>
    </aside>
  );
}

function Group({
  label,
  onAdd,
  action,
  children,
}: {
  label: string;
  onAdd?: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-0.5">
      <div className="flex h-8 items-center justify-between pl-2">
        <span className="section-label px-0">{label}</span>
        {onAdd && (
          <IconButton label={`new ${label.toLowerCase()} channel`} size="sm" onClick={onAdd}>
            <Plus />
          </IconButton>
        )}
        {action}
      </div>
      {children}
    </div>
  );
}

function ChannelRow({
  icon,
  name,
  badge,
  mentionCount,
  hint,
  active,
  onSelect,
  actions,
}: {
  icon: ReactNode;
  name: string;
  badge?: number;
  mentionCount?: number;
  hint?: string;
  active: boolean;
  onSelect: () => void;
  actions?: ReactNode;
}) {
  const hasMentions = Boolean(mentionCount && mentionCount > 0);
  return (
    <div
      className={cn(
        "flex items-center rounded-md border pr-1 transition-colors",
        active ? "border-line bg-raised" : "border-transparent hover:bg-raised",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          "row flex-1 hover:bg-transparent",
          active && "font-medium text-fg",
          !active && (!!badge || hasMentions) && "row-unread",
        )}
      >
        <span className="text-faint">{icon}</span>
        <span className="flex-1 truncate">{name}</span>
        {!!badge && (
          <span className="inline-flex shrink-0 items-center gap-1">
            {hasMentions && (
              <AtSign
                size={12}
                className="shrink-0 text-accent"
                aria-label={`${mentionCount} unread ${mentionCount === 1 ? "mention" : "mentions"}`}
              />
            )}
            <span className="badge">{badge > 99 ? "99+" : badge}</span>
          </span>
        )}
        {hint && <span className="text-xs text-faint">{hint}</span>}
      </button>
      {actions && (
        <Menu
          trigger={
            <IconButton label="more actions" size="sm" className="hover:bg-surface">
              <MoreHorizontal />
            </IconButton>
          }
        >
          {actions}
        </Menu>
      )}
    </div>
  );
}

function VoiceRow({
  channel,
  voice,
  occupants,
  self,
  deafened,
  onDeafen,
  openShare,
  onOpenShare,
  showVoiceBar,
  onDelete,
}: {
  channel: Channel;
  voice: Voice;
  occupants: VoiceOccupant[];
  self: string;
  deafened: boolean;
  onDeafen: (value: boolean) => void;
  openShare?: string | null;
  onOpenShare?: (id: string) => void;
  showVoiceBar: boolean;
  onDelete?: () => void;
}) {
  const { enabled: showAvatars } = useAvatars();
  const active = voice.channel?.id === channel.id;
  if (active && showVoiceBar)
    return (
      <VoiceBar
        voice={voice}
        self={self}
        deafened={deafened}
        onDeafen={onDeafen}
        openShare={openShare}
        onOpenShare={onOpenShare}
        occupants={occupants}
        className="my-1"
      />
    );
  return (
    <div>
      <ChannelRow
        icon={<Volume2 size={14} />}
        name={channel.name}
        hint={active ? (voice.status === "live" ? "live" : "connecting…") : "join"}
        active={active}
        onSelect={() => {
          if (!active) voice.join(channel);
        }}
        actions={
          !active && onDelete && !channel.permanent && occupants.length === 0 ? (
            <MenuItem
              onSelect={() => {
                void onDelete();
              }}
              danger
            >
              <Trash2 size={14} /> delete channel
            </MenuItem>
          ) : undefined
        }
      />
      {occupants.length > 0 && (
        <ul className="space-y-0.5 pb-1 pl-7">
          {occupants.map((o) => (
            <li key={o.name} className="flex items-center gap-2 text-sm text-muted">
              {showAvatars ? <UserAvatar username={o.name} size={20} /> : <Dot on={false} />}
              <span className="min-w-0 flex-1 truncate" style={{ color: userColor(o.name) }}>
                {o.name}
              </span>
              <VoiceMarks muted={o.muted} deafened={o.deafened} className="pr-1" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function UserList({
  users,
  online,
  onSelectUser,
}: {
  users: UserSummary[];
  online: Set<string>;
  onSelectUser: (u: UserSummary) => void;
}) {
  const { enabled: showAvatars } = useAvatars();
  const sorted = users
    .filter((u) => !u.inactive)
    .sort(
      (a, b) =>
        Number(online.has(b.username)) - Number(online.has(a.username)) ||
        a.username.localeCompare(b.username),
    );
  return (
    <ul className="space-y-0.5">
      {sorted.map((u) => {
        const isOnline = online.has(u.username);
        return (
          <li key={u.id}>
            <button
              type="button"
              onClick={() => onSelectUser(u)}
              className={cn(
                "row w-full",
                u.status && "items-start py-1.5",
                !isOnline && "text-faint",
              )}
            >
              {showAvatars ? (
                <UserAvatar
                  username={u.username}
                  userId={u.id}
                  size={20}
                  offline={!isOnline}
                  className={u.status ? "mt-0.5" : undefined}
                />
              ) : (
                <Dot on={isOnline} className={u.status ? "mt-1.5" : undefined} />
              )}
              <span className="min-w-0 flex-1">
                <span
                  className="block truncate"
                  style={isOnline ? { color: userColor(u.username) } : undefined}
                >
                  {u.username}
                </span>
                {u.status && (
                  <span
                    className="block truncate text-xs text-faint"
                    title={formatEmojiPlain(u.status)}
                  >
                    <EmojiText text={u.status} />
                  </span>
                )}
              </span>
              {showAvatars && <Dot on={isOnline} className={u.status ? "mt-1.5" : undefined} />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NewChannel({
  onSubmit,
  onCancel,
}: {
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  return (
    <form
      className="px-1 py-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSubmit(name.trim());
      }}
    >
      <TextInput
        autoFocus
        value={name}
        placeholder="channel name"
        aria-label="channel name"
        onValueChange={setName}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        onBlur={onCancel}
      />
    </form>
  );
}

function NewGroup({
  users,
  onCreate,
}: {
  users: UserSummary[];
  onCreate: (userIds: number[]) => void;
}) {
  const active = useServerActive();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);

  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setPicked([]);
      }}
    >
      <PopoverTrigger
        render={
          <IconButton label="new group chat" size="sm">
            <Plus />
          </IconButton>
        }
      />
      <PopoverContent align="end" sideOffset={4} aria-label="new group chat" className="w-52 p-1.5">
        <div className="px-2 py-1 text-[0.7rem] tracking-widest text-faint uppercase">
          new group chat
        </div>
        <div className="max-h-52 space-y-0.5 overflow-y-auto">
          {users.map((u) => {
            const checked = picked.includes(u.id);
            return (
              <label
                key={u.id}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-fg transition-colors hover:bg-surface"
              >
                <Checkbox
                  checked={checked}
                  onCheckedChange={(next) =>
                    setPicked((ids) =>
                      next
                        ? ids.includes(u.id)
                          ? ids
                          : [...ids, u.id]
                        : ids.filter((id) => id !== u.id),
                    )
                  }
                  className="flex size-4 shrink-0 items-center justify-center rounded border border-line bg-surface data-checked:border-accent data-checked:bg-accent data-checked:text-accent-fg"
                >
                  <CheckboxIndicator>
                    <Check size={12} aria-hidden="true" />
                  </CheckboxIndicator>
                </Checkbox>
                <span className="truncate">{u.username}</span>
              </label>
            );
          })}
        </div>
        <div className="divider" />
        <Button
          variant="primary"
          size="sm"
          className="w-full"
          disabled={picked.length < 2}
          onClick={() => {
            setOpen(false);
            onCreate(picked);
          }}
        >
          {picked.length < 2 ? "pick two or more" : "start chat"}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function GroupActions({
  channel,
  users,
  onAdd,
  onLeave,
}: {
  channel: Channel;
  users: UserSummary[];
  onAdd: (u: UserSummary) => void;
  onLeave: () => void;
}) {
  const isMember = (u: UserSummary) => channel.members?.includes(u.id);
  const candidates = users.filter((u) => !isMember(u));
  return (
    <>
      <MenuGroup>
        <MenuLabel>members</MenuLabel>
        {users.filter(isMember).map((u) => (
          <div key={u.id} className="px-2.5 py-1 text-sm text-muted">
            {u.username}
          </div>
        ))}
      </MenuGroup>
      {candidates.length > 0 && (
        <MenuGroup>
          <MenuLabel>add</MenuLabel>
          {candidates.map((u) => (
            <MenuItem key={u.id} onSelect={() => onAdd(u)}>
              <UserPlus size={14} /> {u.username}
            </MenuItem>
          ))}
        </MenuGroup>
      )}
      <MenuSeparator />
      <MenuItem danger onSelect={onLeave}>
        <LogOut size={14} /> leave chat
      </MenuItem>
    </>
  );
}

function MuteItems({
  channel,
  muted,
  onToggle,
}: {
  channel: Channel;
  muted: Record<GroupMention, number[]>;
  onToggle: (c: Channel, kind: GroupMention) => void;
}) {
  return groupMentions.map((kind) => (
    <MenuCheckboxItem
      key={kind}
      value={`mute-${kind}`}
      checked={muted[kind].includes(channel.id)}
      onCheckedChange={() => onToggle(channel, kind)}
    >
      mute @{kind}
    </MenuCheckboxItem>
  ));
}

const maxStatusRunes = 120;
const maxStatusEmojiSuggestions = 64;

function StatusDrawer({
  status,
  onSave,
  onClose,
}: {
  status: string;
  onSave: (next: string) => Promise<void>;
  onClose: (focusTrigger?: boolean) => void;
}) {
  const { custom, byName: customByName, showCustom, autocomplete } = useEmojis();
  const [mode, setMode] = useState<"edit" | "emoji">("edit");
  const [draft, setDraft] = useState(status);
  const [saving, setSaving] = useState(false);
  const [caret, setCaret] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<DismissedTrigger | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const savedSelectionRef = useRef<{ start: number; end: number }>({
    start: status.length,
    end: status.length,
  });

  const triggerRules = useMemo<TriggerRule[]>(
    () =>
      autocomplete
        ? [
            {
              char: ":",
              pattern: /[a-z0-9_+-]/i,
              maxLength: 80,
            },
          ]
        : [],
    [autocomplete],
  );

  const rawMatch = useMemo(() => {
    if (mode !== "edit" || !focused || caret === null) return null;
    return findActiveTrigger(draft, caret, triggerRules);
  }, [mode, focused, caret, draft, triggerRules]);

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
    if (!activeMatch || activeMatch.trigger !== ":") return [];
    const q = activeMatch.query.trim();
    if (!q) return [];
    return searchEmojis(q, custom, showCustom, maxStatusEmojiSuggestions).map((item) => ({
      id: `${item.kind}:${item.name}`,
      kind: "emoji",
      label: item.name,
      emoji: item,
      insertText: emojiToken(item),
    }));
  }, [activeMatch, custom, showCustom]);

  const stripOpen = activeMatch !== null && suggestions.length > 0;
  const safeIndex = suggestions.length > 0 ? Math.min(activeIndex, suggestions.length - 1) : 0;

  useEffect(() => {
    setActiveIndex(0);
  }, [activeMatch?.trigger, activeMatch?.start, activeMatch?.query]);

  const normalized = draft.trim().replace(/\s+/g, " ");
  const runeCount = Array.from(normalized).length;
  const overLimit = runeCount > maxStatusRunes;
  const showPreview = hasEmojiShortcode(normalized, customByName, showCustom);

  function syncCaretFrom(el: HTMLInputElement) {
    if (el.selectionStart !== el.selectionEnd) {
      setCaret(null);
      return;
    }
    setCaret(el.selectionStart);
  }

  function pickSuggestion(option: AutocompleteOption) {
    if (!activeMatch) return;
    const { value: nextDraft, caret: nextCaret } = applyTriggerReplacement(
      draft,
      activeMatch,
      option.insertText,
    );
    setDraft(nextDraft);
    setCaret(nextCaret);
    setDismissed(null);
    setActiveIndex(0);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function openEmojiGrid() {
    const el = inputRef.current;
    savedSelectionRef.current = {
      start: el?.selectionStart ?? draft.length,
      end: el?.selectionEnd ?? draft.length,
    };
    setFocused(false);
    setDismissed(null);
    setMode("emoji");
  }

  function returnToEdit(nextCursor?: number) {
    setMode("edit");
    const pos = nextCursor ?? savedSelectionRef.current.end;
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(pos, pos);
      setFocused(true);
      setCaret(pos);
    });
  }

  function insertEmojiFromGrid(item: EmojiItem) {
    const token = `${emojiToken(item)} `;
    const { start, end } = savedSelectionRef.current;
    const safeStart = Math.min(start, draft.length);
    const safeEnd = Math.min(Math.max(end, safeStart), draft.length);
    setDraft((d) => d.slice(0, safeStart) + token + d.slice(safeEnd));
    const pos = safeStart + token.length;
    savedSelectionRef.current = { start: pos, end: pos };
    returnToEdit(pos);
  }

  async function submit(next: string) {
    const nextNormalized = next.trim().replace(/\s+/g, " ");
    if (Array.from(nextNormalized).length > maxStatusRunes) return;
    setSaving(true);
    try {
      await onSave(next);
      onClose(true);
    } finally {
      setSaving(false);
    }
  }

  function onInputKeyDown(e: KeyboardEvent<HTMLInputElement>) {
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
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    }
  }

  function onInputBlur(e: FocusEvent<HTMLInputElement>) {
    const next = e.relatedTarget;
    if (next instanceof Node && containerRef.current?.contains(next)) return;
    setFocused(false);
  }

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label="status editor"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          if (mode === "emoji") returnToEdit();
          else onClose(true);
        }
      }}
      className="mb-2 overflow-hidden rounded-lg border border-line bg-raised"
    >
      {mode === "emoji" ? (
        <div className="flex flex-col">
          <div className="flex items-center justify-between gap-1 border-b border-line px-2 py-1.5">
            <button
              type="button"
              aria-label="back to status"
              onClick={() => returnToEdit()}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-muted transition-colors hover:bg-surface hover:text-fg"
            >
              <ChevronLeft size={13} aria-hidden="true" />
              <span>status</span>
            </button>
            <IconButton
              label="close status editor"
              size="sm"
              className="size-6"
              onClick={() => onClose(true)}
            >
              <X size={13} />
            </IconButton>
          </div>
          <EmojiPicker embedded onPick={insertEmojiFromGrid} onClose={() => returnToEdit()} />
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (stripOpen || overLimit) return;
            void submit(draft);
          }}
        >
          <div className="flex items-center justify-between gap-2 px-2.5 pt-2 pb-1 text-xs text-faint">
            <span>status</span>
            <div className="flex items-center gap-1.5">
              <span className={cn("font-mono tabular-nums", overLimit && "text-danger")}>
                {runeCount}/{maxStatusRunes}
              </span>
              <IconButton
                label="close status editor"
                size="sm"
                className="size-6"
                onClick={() => onClose(true)}
              >
                <X size={13} />
              </IconButton>
            </div>
          </div>
          {stripOpen && (
            <AutocompleteStrip
              id={listboxId}
              label="emoji suggestions"
              options={suggestions}
              activeIndex={safeIndex}
              onHover={setActiveIndex}
              onPick={pickSuggestion}
              className="border-t border-line"
              pillClassName="max-w-[calc(100%-0.5rem)]"
            />
          )}
          <div className="space-y-2 p-2.5 pt-1.5">
            <div className="flex items-center gap-1.5">
              <TextInput
                ref={inputRef}
                autoFocus
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={stripOpen}
                aria-controls={stripOpen ? listboxId : undefined}
                aria-activedescendant={stripOpen ? `${listboxId}-opt-${safeIndex}` : undefined}
                value={draft}
                placeholder="what are you up to?"
                aria-label="status message"
                onFocus={(e) => {
                  setFocused(true);
                  syncCaretFrom(e.currentTarget);
                }}
                onBlur={onInputBlur}
                onClick={(e) => syncCaretFrom(e.currentTarget)}
                onKeyUp={(e) => syncCaretFrom(e.currentTarget)}
                onChange={(e) => {
                  if (document.activeElement === e.currentTarget) setFocused(true);
                  setDraft(e.target.value);
                  syncCaretFrom(e.currentTarget);
                }}
                onKeyDown={onInputKeyDown}
                className="min-w-0 flex-1"
              />
              <IconButton
                label="emoji picker"
                size="sm"
                className="shrink-0"
                onClick={openEmojiGrid}
              >
                <Smile />
              </IconButton>
            </div>
            {showPreview && (
              <div className="truncate rounded bg-surface px-2 py-1 text-xs text-muted">
                <EmojiText text={normalized} />
              </div>
            )}
            <div className="flex items-center justify-end gap-1.5">
              {status && (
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
              <Button type="submit" variant="primary" size="sm" disabled={saving || overLimit}>
                save
              </Button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

function InviteButton() {
  const server = useServer();
  const [copied, setCopied] = useState(false);
  async function invite() {
    try {
      const { token } = await server.api<{ token: string }>("/invites", { method: "POST" });
      const url = server.inviteUrl(token);
      if (await copyText(url)) {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } else {
        toastInfo(`invite link: ${url}`);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "could not create invite");
    }
  }
  return (
    <IconButton
      label={copied ? "invite link copied" : "create invite link"}
      size="sm"
      onClick={invite}
    >
      {copied ? <Check /> : <UserPlus />}
    </IconButton>
  );
}
