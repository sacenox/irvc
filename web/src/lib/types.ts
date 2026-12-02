export interface User {
  id: number;
  username: string;
  createdAt: number;
  trusted: boolean;
}

export interface UserSummary {
  id: number;
  username: string;
}

export interface Channel {
  id: number;
  type: "text" | "voice" | "dm" | "group";
  name: string;
  members?: number[];
  position: number;
  permanent: boolean;
  unread?: number;
}

export type BuiltInReaction = "+1" | "-1" | "heart" | "laugh";

export type Reaction = string;

export interface CustomEmoji {
  name: string;
  url: string;
  source: "upload" | "pack";
  createdBy?: number;
}

export interface Preview {
  url: string;
  kind: "card" | "image" | "other" | "none";
  title?: string;
  description?: string;
  image?: string;
  site?: string;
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
  unread: { channelId: number; kind: MentionKind; count: number }[];
}

export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
}

export interface Gif {
  url: string;
  preview: string;
}

// One user sitting in a voice channel, as broadcast with presence.
export interface VoiceOccupant {
  name: string;
  muted: boolean;
  deafened: boolean;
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
    | "emoji_delete";
  message?: Message;
  users?: string[];
  roster?: UserSummary[];
  voice?: Record<string, VoiceOccupant[]>;
  channel?: Channel;
  channelId?: number;
  username?: string;
  emoji?: CustomEmoji;
  emojiName?: string;
}
