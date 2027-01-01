package main

import (
	"database/sql"
	"log"
	"time"

	_ "modernc.org/sqlite"
)

type User struct {
	ID        int64  `json:"id"`
	Username  string `json:"username"`
	PassHash  string `json:"-"`
	CreatedAt int64  `json:"createdAt"`
	Trusted   bool   `json:"trusted"`
	Status    string `json:"status,omitempty"`
	Avatar    string `json:"avatar,omitempty"`
	Inactive  bool   `json:"inactive,omitempty"`
}

type Channel struct {
	ID        int64   `json:"id"`
	Type      string  `json:"type"`
	Name      string  `json:"name"`
	Topic     string  `json:"topic,omitempty"`
	Position  int     `json:"position"`
	Permanent bool    `json:"permanent"`
	Unread    int     `json:"unread"`
	Members   []int64 `json:"members,omitempty"`
}

type Message struct {
	ID           int64               `json:"id"`
	ChannelID    int64               `json:"channelId"`
	UserID       int64               `json:"userId"`
	Username     string              `json:"username"`
	Body         string              `json:"body"`
	CreatedAt    int64               `json:"createdAt"`
	EditedAt     int64               `json:"editedAt,omitempty"`
	ReplyToID    int64               `json:"replyToId,omitempty"`
	ReplyTo      *ReplyRef           `json:"replyTo,omitempty"`
	ThreadRootID int64               `json:"threadRootId,omitempty"`
	ThreadCount  int                 `json:"threadCount,omitempty"`
	ThreadLastAt int64               `json:"threadLastAt,omitempty"`
	ThreadUsers  []string            `json:"threadUsers,omitempty"`
	Reactions    map[string][]string `json:"reactions,omitempty"`
	Preview      *Preview            `json:"preview,omitempty"`
}

func OpenDB(path string) *sql.DB {
	dsn := path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		log.Fatalf("open db: %v", err)
	}
	if err := db.Ping(); err != nil {
		log.Fatalf("ping db: %v", err)
	}
	migrate(db)
	return db
}

const schema = `
CREATE TABLE IF NOT EXISTS users (
	id                       INTEGER PRIMARY KEY AUTOINCREMENT,
	username                 TEXT NOT NULL UNIQUE,
	pass_hash                TEXT NOT NULL,
	created_at               INTEGER NOT NULL,
	status                   TEXT NOT NULL DEFAULT '',
	avatar                   TEXT NOT NULL DEFAULT '',
	last_login_at            INTEGER NOT NULL DEFAULT 0,
	inactive                 INTEGER NOT NULL DEFAULT 0,
	recovery_email           TEXT NOT NULL DEFAULT '',
	recovery_code_hash       TEXT NOT NULL DEFAULT '',
	recovery_code_created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS recovery_tokens (
	token_hash TEXT PRIMARY KEY,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	expires_at INTEGER NOT NULL,
	created_at INTEGER NOT NULL,
	used_at    INTEGER
);
CREATE TABLE IF NOT EXISTS invites (
	token      TEXT PRIMARY KEY,
	created_by INTEGER,
	expires_at INTEGER NOT NULL,
	used_by    INTEGER,
	used_at    INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
	id         TEXT PRIMARY KEY,
	user_id    INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_tokens (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	token_hash TEXT NOT NULL UNIQUE,
	created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS channels (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	type       TEXT NOT NULL,
	name       TEXT NOT NULL,
	topic      TEXT NOT NULL DEFAULT '',
	position   INTEGER NOT NULL,
	created_at INTEGER NOT NULL,
	permanent  INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS messages (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	channel_id     INTEGER NOT NULL,
	user_id        INTEGER NOT NULL,
	body           TEXT NOT NULL,
	created_at     INTEGER NOT NULL,
	edited_at      INTEGER,
	reply_to_id    INTEGER,
	thread_root_id INTEGER
);
CREATE TABLE IF NOT EXISTS reactions (
	message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	reaction   TEXT NOT NULL,
	PRIMARY KEY (message_id, user_id, reaction)
);
CREATE TABLE IF NOT EXISTS pins (
	message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
	channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
	pinned_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS read_state (
	user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	channel_id           INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
	last_read_message_id INTEGER NOT NULL DEFAULT 0,
	updated_at           INTEGER NOT NULL,
	PRIMARY KEY (user_id, channel_id)
);
CREATE TABLE IF NOT EXISTS user_settings (
	user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	data       TEXT NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_prefs (
	user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	channel_id    INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
	mute_everyone INTEGER NOT NULL DEFAULT 0,
	mute_here     INTEGER NOT NULL DEFAULT 0,
	hidden        INTEGER NOT NULL DEFAULT 0,
	updated_at    INTEGER NOT NULL,
	PRIMARY KEY (user_id, channel_id)
);
CREATE TABLE IF NOT EXISTS members (
	channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	PRIMARY KEY (channel_id, user_id)
);
CREATE TABLE IF NOT EXISTS mentions (
	message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	kind       TEXT NOT NULL,
	PRIMARY KEY (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS emojis (
	name       TEXT PRIMARY KEY,
	media_name TEXT NOT NULL,
	created_by INTEGER,
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mentions_user ON mentions(user_id, message_id);
CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, id);
CREATE INDEX IF NOT EXISTS idx_pins_channel ON pins(channel_id, message_id);
CREATE INDEX IF NOT EXISTS idx_recovery_tokens_user ON recovery_tokens(user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_dm ON channels(name) WHERE type = 'dm';
CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_name ON channels(type, name) WHERE type != 'dm';
`

func migrate(db *sql.DB) {
	if _, err := db.Exec(schema); err != nil {
		log.Fatalf("migrate: %v", err)
	}
	db.Exec(`ALTER TABLE messages ADD COLUMN edited_at INTEGER`)
	db.Exec(`ALTER TABLE messages ADD COLUMN preview TEXT`)
	db.Exec(`ALTER TABLE messages ADD COLUMN reply_to_id INTEGER`)
	db.Exec(`ALTER TABLE messages ADD COLUMN thread_root_id INTEGER`)
	db.Exec(`CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_root_id, id)`)
	db.Exec(`CREATE INDEX IF NOT EXISTS idx_messages_replies ON messages(channel_id, thread_root_id, id) WHERE thread_root_id IS NOT NULL`)
	db.Exec(`CREATE INDEX IF NOT EXISTS idx_messages_user ON messages(user_id, id)`)
	migrateSearch(db)
	db.Exec(`ALTER TABLE channels ADD COLUMN permanent INTEGER NOT NULL DEFAULT 0`)
	db.Exec(`ALTER TABLE channels ADD COLUMN topic TEXT NOT NULL DEFAULT ''`)
	db.Exec(`ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT ''`)
	db.Exec(`ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''`)
	db.Exec(`ALTER TABLE users ADD COLUMN recovery_email TEXT NOT NULL DEFAULT ''`)
	db.Exec(`ALTER TABLE users ADD COLUMN recovery_code_hash TEXT NOT NULL DEFAULT ''`)
	db.Exec(`ALTER TABLE users ADD COLUMN recovery_code_created_at INTEGER NOT NULL DEFAULT 0`)
	db.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_recovery_email ON users(recovery_email) WHERE recovery_email != ''`)
	migrateUsersInactivity(db)
	db.Exec(`UPDATE channels SET permanent = 1 WHERE name = 'general' AND type IN ('text', 'voice')`)
	for oldKey, newKey := range map[string]string{
		"+1":    "👍",
		"-1":    "👎",
		"heart": "❤️",
		"laugh": "😂",
	} {
		db.Exec(`UPDATE OR IGNORE reactions SET reaction = ? WHERE reaction = ?`, newKey, oldKey)
		db.Exec(`DELETE FROM reactions WHERE reaction = ?`, oldKey)
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM channels WHERE type IN ('text', 'voice')`).Scan(&n); err != nil {
		log.Fatalf("count channels: %v", err)
	}
	if n > 0 {
		return
	}
	now := time.Now().Unix()
	seed := []struct {
		kind, name string
		pos        int
	}{
		{"text", "general", 0},
		{"voice", "general", 1},
	}
	for _, c := range seed {
		if _, err := db.Exec(
			`INSERT INTO channels (type, name, position, created_at, permanent) VALUES (?, ?, ?, ?, 1)`,
			c.kind, c.name, c.pos, now,
		); err != nil {
			log.Fatalf("seed channels: %v", err)
		}
	}
}

func migrateSearch(db *sql.DB) {
	var exists int
	if err := db.QueryRow(
		`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'`,
	).Scan(&exists); err != nil {
		log.Fatalf("check messages_fts: %v", err)
	}
	stmts := []string{
		`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
			body,
			content='messages',
			content_rowid='id',
			tokenize='unicode61'
		)`,
		`CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages BEGIN
			INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body);
		END`,
		`CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages BEGIN
			INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', old.id, old.body);
		END`,
		`CREATE TRIGGER IF NOT EXISTS messages_fts_update AFTER UPDATE OF body ON messages BEGIN
			INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', old.id, old.body);
			INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body);
		END`,
	}
	tx, err := db.Begin()
	if err != nil {
		log.Fatalf("migrate search begin: %v", err)
	}
	defer tx.Rollback()
	for _, stmt := range stmts {
		if _, err := tx.Exec(stmt); err != nil {
			log.Fatalf("migrate search: %v", err)
		}
	}
	if exists == 0 {
		if _, err := tx.Exec(`INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')`); err != nil {
			log.Fatalf("rebuild messages_fts: %v", err)
		}
	}
	if err := tx.Commit(); err != nil {
		log.Fatalf("migrate search commit: %v", err)
	}
}

func migrateUsersInactivity(db *sql.DB) {
	db.Exec(`ALTER TABLE users ADD COLUMN last_login_at INTEGER NOT NULL DEFAULT 0`)
	db.Exec(`ALTER TABLE users ADD COLUMN inactive INTEGER NOT NULL DEFAULT 0`)
	now := time.Now().Unix()
	sessionSec := int64(sessionTTL / time.Second)
	_, err := db.Exec(`
		UPDATE users
		SET last_login_at = MAX(
			created_at,
			MIN(?, COALESCE((SELECT MAX(s.expires_at) - ? FROM sessions s WHERE s.user_id = users.id), 0)),
			COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.user_id = users.id), 0),
			COALESCE((SELECT MAX(r.updated_at) FROM read_state r WHERE r.user_id = users.id), 0),
			COALESCE((SELECT MAX(t.created_at) FROM bot_tokens t WHERE t.user_id = users.id), 0)
		)
		WHERE last_login_at = 0
	`, now, sessionSec)
	if err != nil {
		log.Fatalf("migrate users inactivity: %v", err)
	}
}
