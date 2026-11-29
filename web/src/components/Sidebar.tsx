import { useState, type ReactNode } from "react";
import {
  AtSign,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Hash,
  LogOut,
  MoreHorizontal,
  Plus,
  Settings as SettingsIcon,
  Trash2,
  UserPlus,
  Users,
  Volume2,
} from "lucide-react";
import { cn } from "cn";
import { Button, IconButton, Menu, MenuItem, MenuLabel, Dot, VoiceMarks } from "@/ui";
import { api } from "../lib/api";
import { byName } from "../lib/channels";
import { groupMentions } from "../lib/mentions";
import type { Channel, GroupMention, UserSummary, VoiceOccupant } from "../lib/types";
import type { Voice } from "../lib/voice";
import VoiceBar from "./VoiceBar";
import { userColor } from "../lib/scheme";

interface Props {
  channels: Channel[];
  unread: Record<number, number>;
  selected: Channel | null;
  mentions: number;
  mentionsOpen: boolean;
  mutedMentions: Record<GroupMention, number[]>;
  onOpenMentions: () => void;
  onToggleMute: (c: Channel, kind: GroupMention) => void;
  users: UserSummary[];
  online: Set<string>;
  username: string;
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
  onOpenSettings: () => void;
  onLogout: () => void;
}

export default function Sidebar({
  channels,
  unread,
  selected,
  mentions,
  mentionsOpen,
  mutedMentions,
  onOpenMentions,
  onToggleMute,
  users,
  online,
  username,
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
  onOpenSettings,
  onLogout,
}: Props) {
  const [creating, setCreating] = useState<"text" | "voice" | null>(null);
  const [showUsers, setShowUsers] = useState(true);

  const texts = channels.filter((c) => c.type === "text").sort(byName);
  const voices = channels.filter((c) => c.type === "voice").sort(byName);
  const dms = channels.filter((c) => c.type === "dm" || c.type === "group").sort(byName);
  const others = users.filter((u) => u.username !== username);

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-line bg-surface">
      <div className="flex h-12 shrink-0 items-center px-4 text-sm font-semibold tracking-wide text-accent">
        irvc
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-2 pb-2">
        <ChannelRow
          icon={<Bell size={14} />}
          name="mentions"
          badge={mentions}
          active={mentionsOpen}
          onSelect={onOpenMentions}
        />

        <Group label="Text" onAdd={trusted ? () => setCreating("text") : undefined}>
          {texts.map((c) => (
            <ChannelRow
              key={c.id}
              icon={<Hash size={14} />}
              name={c.name}
              badge={unread[c.id]}
              active={selected?.id === c.id}
              onSelect={() => onSelect(c)}
              actions={(close) => (
                <>
                  <MuteItems channel={c} muted={mutedMentions} onToggle={onToggleMute} />
                  {!c.permanent && trusted && (
                    <>
                      <div className="divider" />
                      <MenuItem onClick={() => (close(), onDeleteChannel(c))} danger>
                        <Trash2 size={14} /> delete channel
                      </MenuItem>
                    </>
                  )}
                </>
              )}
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

        <Group label="Direct messages" action={<NewGroup users={others} onCreate={onCreateGroup} />}>
          {dms.map((c) => (
            <ChannelRow
              key={c.id}
              icon={c.type === "group" ? <Users size={14} /> : <AtSign size={14} />}
              name={c.name}
              badge={unread[c.id]}
              active={selected?.id === c.id}
              onSelect={() => onSelect(c)}
              actions={(close) =>
                c.type === "group" ? (
                  <>
                    <MuteItems channel={c} muted={mutedMentions} onToggle={onToggleMute} />
                    <div className="divider" />
                    <GroupActions
                      channel={c}
                      users={users}
                      onAdd={(u) => (close(), onAddMember(c, u))}
                      onLeave={() => (close(), onLeaveGroup(c))}
                    />
                  </>
                ) : (
                  <MenuItem onClick={() => (close(), onCloseDM(c))}>close</MenuItem>
                )
              }
            />
          ))}
        </Group>

        <Group label="People" toggle={{ open: showUsers, set: () => setShowUsers((v) => !v) }}>
          {showUsers && <UserList users={users} online={online} onSelectUser={onSelectUser} />}
        </Group>
      </nav>

      <div className="shrink-0 px-2 pb-2">
        {/* Voice channel calls render in place in the Voice list; DM calls have no row. */}
        {voice.channel?.type === "dm" && (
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
        <div className="flex items-center gap-2 rounded-md px-2 py-1.5">
          <Dot on />
          <span className="min-w-0 flex-1 truncate text-sm">{username}</span>
          <InviteButton />
          <IconButton label="settings" size="sm" onClick={onOpenSettings}>
            <SettingsIcon />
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
  toggle,
  children,
}: {
  label: string;
  onAdd?: () => void;
  action?: ReactNode;
  toggle?: { open: boolean; set: () => void };
  children: ReactNode;
}) {
  return (
    <div className="space-y-0.5">
      <div className="flex h-8 items-center justify-between pl-2">
        {toggle ? (
          <button
            type="button"
            onClick={toggle.set}
            className="section-label flex items-center gap-1 px-0 hover:text-muted"
          >
            {toggle.open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {label}
          </button>
        ) : (
          <span className="section-label px-0">{label}</span>
        )}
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
  actions?: (close: () => void) => ReactNode;
}) {
  return (
    // The wrapper carries the active/hover chrome so it surrounds the actions button too.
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
      {actions && <Menu trigger={<MoreButton />}>{actions}</Menu>}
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
  onDelete?: () => void;
}) {
  const active = voice.channel?.id === channel.id;
  // Once joined, the row becomes the call panel: same outline, roster and controls.
  if (active)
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
        hint="join"
        active={false}
        onSelect={() => voice.join(channel)}
        actions={
          onDelete && !channel.permanent && occupants.length === 0
            ? (close) => (
                <MenuItem onClick={() => (close(), onDelete())} danger>
                  <Trash2 size={14} /> delete channel
                </MenuItem>
              )
            : undefined
        }
      />
      {occupants.length > 0 && (
        <ul className="space-y-0.5 pb-1 pl-7">
          {occupants.map((o) => (
            <li key={o.name} className="flex items-center gap-2 text-sm text-muted">
              <Dot on={false} />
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
  const sorted = [...users].sort(
    (a, b) =>
      Number(online.has(b.username)) - Number(online.has(a.username)) ||
      a.username.localeCompare(b.username),
  );
  return (
    <ul className="space-y-0.5">
      {sorted.map((u) => (
        <li key={u.id}>
          <button
            type="button"
            onClick={() => onSelectUser(u)}
            className={cn("row w-full", !online.has(u.username) && "text-faint")}
          >
            <Dot on={online.has(u.username)} />
            <span
              className="flex-1 truncate"
              style={online.has(u.username) ? { color: userColor(u.username) } : undefined}
            >
              {u.username}
            </span>
          </button>
        </li>
      ))}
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
      <input
        autoFocus
        value={name}
        placeholder="channel name"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        onBlur={onCancel}
        className="input input-md"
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
  const [picked, setPicked] = useState<number[]>([]);
  return (
    <Menu
      trigger={
        <IconButton label="new group chat" size="sm" onClick={() => setPicked([])}>
          <Plus />
        </IconButton>
      }
    >
      {(close) => (
        <>
          <MenuLabel>new group chat</MenuLabel>
          {users.map((u) => (
            <MenuItem
              key={u.id}
              onClick={() =>
                setPicked((ids) => (ids.includes(u.id) ? ids.filter((id) => id !== u.id) : [...ids, u.id]))
              }
            >
              <Check size={14} className={cn(!picked.includes(u.id) && "invisible")} />
              {u.username}
            </MenuItem>
          ))}
          <div className="divider" />
          <Button
            variant="primary"
            size="sm"
            className="w-full"
            disabled={picked.length < 2}
            onClick={() => (close(), onCreate(picked))}
          >
            {picked.length < 2 ? "pick two or more" : "start chat"}
          </Button>
        </>
      )}
    </Menu>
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
      <MenuLabel>members</MenuLabel>
      {users.filter(isMember).map((u) => (
        <div key={u.id} className="px-2.5 py-1 text-sm text-muted">
          {u.username}
        </div>
      ))}
      {candidates.length > 0 && <MenuLabel>add</MenuLabel>}
      {candidates.map((u) => (
        <MenuItem key={u.id} onClick={() => onAdd(u)}>
          <UserPlus size={14} /> {u.username}
        </MenuItem>
      ))}
      <div className="divider" />
      <MenuItem danger onClick={onLeave}>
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
    <MenuItem key={kind} onClick={() => onToggle(channel, kind)}>
      <Check size={14} className={cn(!muted[kind].includes(channel.id) && "invisible")} />
      mute @{kind}
    </MenuItem>
  ));
}

function MoreButton() {
  return (
    <IconButton label="more actions" size="sm" className="hover:bg-surface">
      <MoreHorizontal />
    </IconButton>
  );
}

function InviteButton() {
  const [copied, setCopied] = useState(false);
  async function invite() {
    try {
      const { token } = await api<{ token: string }>("/invites", { method: "POST" });
      await navigator.clipboard.writeText(`${window.location.origin}/join?token=${token}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard or API refused; nothing useful to show here
    }
  }
  return (
    <IconButton label={copied ? "invite link copied" : "create invite link"} size="sm" onClick={invite}>
      {copied ? <Check /> : <UserPlus />}
    </IconButton>
  );
}
