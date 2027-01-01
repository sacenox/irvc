import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AtSign,
  Bell,
  Check,
  ChevronDown,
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
} from "lucide-react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import {
  TriggerMenu,
  TriggerMenuContent,
  TriggerMenuInput,
  TriggerMenuItem,
  TriggerMenuList,
  TriggerMenuStatus,
  createTriggerMenuController,
  type TriggerDefinition,
} from "@ui-sdk/react/trigger-menu";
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
import type { Channel, GroupMention, UserSummary, VoiceOccupant } from "../lib/types";
import type { Voice } from "../lib/voice";
import EmojiPicker from "./EmojiPicker";
import VoiceBar from "./VoiceBar";
import { userColor } from "../lib/scheme";

interface Props {
  channels: Channel[];
  unread: Record<number, number>;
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
  const { enabled: showAvatars } = useAvatars();
  const [creating, setCreating] = useState<"text" | "voice" | null>(null);
  const [showUsers, setShowUsers] = useState(true);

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

      <nav className="flex-1 space-y-5 overflow-y-auto px-2 pb-2">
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

      <div className="shrink-0 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:pb-2">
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
        <div className="flex items-center gap-1.5 rounded-md px-1 py-1">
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
          <StatusEditor username={username} status={status} onSave={onSetStatus} />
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
  hint,
  active,
  onSelect,
  actions,
}: {
  icon: ReactNode;
  name: string;
  badge?: number;
  hint?: string;
  active: boolean;
  onSelect: () => void;
  actions?: ReactNode;
}) {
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
          !active && !!badge && "row-unread",
        )}
      >
        <span className="text-faint">{icon}</span>
        <span className="flex-1 truncate">{name}</span>
        {!!badge && <span className="badge">{badge > 99 ? "99+" : badge}</span>}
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
const maxStatusEmojiSuggestions = 8;

function StatusEditor({
  username,
  status,
  onSave,
}: {
  username: string;
  status: string;
  onSave: (next: string) => Promise<void>;
}) {
  const server = useServer();
  const active = useServerActive();
  const { enabled: showAvatars } = useAvatars();
  const { custom, byName: customByName, showCustom, autocomplete } = useEmojis();
  const [open, setOpen] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [draft, setDraft] = useState(status);
  const [saving, setSaving] = useState(false);
  const [triggerMenu] = useState(() => createTriggerMenuController());
  const [popoverEl, setPopoverEl] = useState<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!active) {
      setOpen(false);
      setShowPicker(false);
      triggerMenu.close();
    }
  }, [active, triggerMenu]);

  const triggers = useMemo<TriggerDefinition<string>[]>(
    () =>
      autocomplete
        ? [
            {
              char: ":",
              pattern: /[a-z0-9_+-]/i,
              maxLength: 32,
              filter: false,
              insert: (item) => `${item.value} `,
            },
          ]
        : [],
    [autocomplete],
  );

  const normalized = draft.trim().replace(/\s+/g, " ");
  const runeCount = Array.from(normalized).length;
  const overLimit = runeCount > maxStatusRunes;
  const showPreview = hasEmojiShortcode(normalized, customByName, showCustom);

  function insertEmoji(item: EmojiItem) {
    const token = `${emojiToken(item)} `;
    const el = inputRef.current;
    if (!el) {
      setDraft((d) => d + token);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    setDraft((d) => d.slice(0, start) + token + d.slice(end));
    const pos = start + token.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  }

  async function submit(next: string) {
    const nextNormalized = next.trim().replace(/\s+/g, " ");
    if (Array.from(nextNormalized).length > maxStatusRunes) return;
    setSaving(true);
    try {
      await onSave(next);
      setShowPicker(false);
      triggerMenu.close();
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
        if (next) {
          setDraft(status);
        } else {
          setShowPicker(false);
          triggerMenu.close();
        }
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label="set status"
            title={status ? `${username}: ${formatEmojiPlain(status)}` : "set status"}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-raised"
          >
            {!showAvatars && <Dot on />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-fg">{username}</span>
              <span className={cn("block truncate text-xs", status ? "text-muted" : "text-faint")}>
                {status ? <EmojiText text={status} /> : "set status"}
              </span>
            </span>
          </button>
        }
      />
      <PopoverContent
        ref={setPopoverEl}
        side="top"
        align="start"
        sideOffset={6}
        aria-label="status message"
        className="w-72 max-w-[calc(100vw-1rem)] p-2.5"
      >
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (triggerMenu.isOpen() || overLimit) return;
            void submit(draft);
          }}
        >
          <div className="flex items-center justify-between text-xs text-faint">
            <span>status</span>
            <span className={cn("font-mono tabular-nums", overLimit && "text-danger")}>
              {runeCount}/{maxStatusRunes}
            </span>
          </div>
          <TriggerMenu controller={triggerMenu} triggers={triggers} autoHighlight loop>
            <div className="flex items-center gap-1.5">
              <TriggerMenuInput
                render={
                  <TextInput
                    ref={inputRef}
                    autoFocus
                    value={draft}
                    placeholder="what are you up to?"
                    aria-label="status message"
                    onChange={(e) => setDraft(e.target.value)}
                    className="min-w-0 flex-1"
                  />
                }
              />
              <Popover open={showPicker} onOpenChange={setShowPicker}>
                <PopoverTrigger
                  render={
                    <IconButton label="emoji picker" size="sm" className="shrink-0">
                      <Smile />
                    </IconButton>
                  }
                />
                <PopoverContent
                  anchor={popoverEl}
                  side="top"
                  align="start"
                  sideOffset={8}
                  finalFocus={() => inputRef.current}
                  aria-label="emoji picker"
                  className="p-0"
                >
                  <EmojiPicker
                    onPick={(item) => {
                      insertEmoji(item);
                      setShowPicker(false);
                    }}
                    onClose={() => setShowPicker(false)}
                  />
                </PopoverContent>
              </Popover>
            </div>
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
                  state.trigger === ":" && state.query.trim()
                    ? searchEmojis(state.query, custom, showCustom, maxStatusEmojiSuggestions).map(
                        (emoji) => (
                          <TriggerMenuItem
                            key={`${emoji.kind}:${emoji.name}`}
                            value={emojiToken(emoji)}
                            label={emoji.name}
                            className="menu-item"
                          >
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
                          </TriggerMenuItem>
                        ),
                      )
                    : null
                }
              </TriggerMenuList>
            </TriggerMenuContent>
          </TriggerMenu>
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
        </form>
      </PopoverContent>
    </Popover>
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
