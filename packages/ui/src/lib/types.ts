import type { SyncedSettings } from "./sync";

export interface User {
  id: number;
  username: string;
  createdAt: number;
  trusted: boolean;
  status?: string;
  avatar?: string;
  inactive?: boolean;
}

export interface ServerInfo {
  apiVersion: number;
  emailEnabled: boolean;
  maxUpload?: number;
}

export interface RecoverySettings {
  hasRecoveryCode: boolean;
  recoveryCodeCreatedAt?: number;
  email: string;
  emailEnabled: boolean;
}

export interface UserSummary {
  id: number;
  username: string;
  status?: string;
  avatar?: string;
  inactive?: boolean;
}

export interface Channel {
  id: number;
  type: "text" | "voice" | "dm" | "group";
  name: string;
  topic?: string;
  members?: number[];
  position: number;
  permanent: boolean;
  unread?: number;
  unreadThreads?: number;
  unreadMentions?: number;
}

export type Reaction = string;

export interface CustomEmoji {
  name: string;
  url: string;
  source: "upload" | "pack";
  createdBy?: number;
}

export interface PreviewVideo {
  url: string;
  kind: "embed" | "stream";
  type?: string;
  width?: number;
  height?: number;
}

export interface Preview {
  url: string;
  kind: "card" | "image" | "other" | "none";
  title?: string;
  description?: string;
  image?: string;
  site?: string;
  video?: PreviewVideo;
}

export interface ReplyRef {
  id: number;
  username?: string;
  body?: string;
  deleted?: boolean;
}

export interface Message {
  id: number;
  channelId: number;
  userId: number;
  username: string;
  body: string;
  createdAt: number;
  editedAt?: number;
  replyToId?: number;
  replyTo?: ReplyRef;
  threadRootId?: number;
  threadCount?: number;
  threadLastAt?: number;
  threadUsers?: string[];
  reactions?: Record<string, string[]>;
  preview?: Preview;
}

export interface ThreadResponse {
  root: Message;
  replies: Message[];
}

export interface ThreadItem {
  message: Message;
  channel: Channel;
  lastReplyId: number;
}

export interface ThreadPage {
  threads: ThreadItem[];
  hasMore: boolean;
}

export type GroupMention = "everyone" | "here";

export type MentionKind = "direct" | GroupMention;

export interface Mention {
  message: Message;
  channel: Channel;
  kind: MentionKind;
  unread: boolean;
}

export interface MentionPage {
  mentions: Mention[];
  hasMore: boolean;
  unread: { channelId: number; threadRootId?: number; kind: MentionKind; count: number }[];
}

export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
  hasNewer?: boolean;
}

export interface SearchResult {
  message: Message;
  channel: Channel;
}

export interface SearchPage {
  results: SearchResult[];
  hasMore: boolean;
}

export interface Gif {
  url: string;
  preview: string;
}

export interface VoiceOccupant {
  name: string;
  muted: boolean;
  deafened: boolean;
}

export interface ChannelPrefs {
  channelId: number;
  muteEveryone: boolean;
  muteHere: boolean;
  hidden: boolean;
}

export interface UserPrefs {
  settings: SyncedSettings | null;
  channels: ChannelPrefs[];
}

export interface WSEvent {
  type:
    | "message"
    | "message_edit"
    | "message_delete"
    | "presence"
    | "pong"
    | "channel"
    | "channel_delete"
    | "ring"
    | "ring_end"
    | "pin"
    | "unpin"
    | "typing"
    | "mentions"
    | "emoji_add"
    | "emoji_delete"
    | "read_state"
    | "settings";
  prefs?: UserPrefs;
  lastReadMessageId?: number;
  threadRootId?: number;
  message?: Message;
  users?: string[];
  roster?: UserSummary[];
  voice?: Record<string, VoiceOccupant[]>;
  channel?: Channel;
  channelId?: number;
  username?: string;
  emoji?: CustomEmoji;
  emojiName?: string;
  build?: string;
}
