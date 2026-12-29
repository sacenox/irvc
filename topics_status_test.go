package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func topicStatusServer(t *testing.T) (*Server, *gin.Engine) {
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	db := OpenDB(filepath.Join(t.TempDir(), "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{cfg: cfg, db: db, hub: newHub(db)}
	for i, name := range []string{"ana", "bob", "cat"} {
		db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (?, ?, 'x', 0)`, i+1, name)
		db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`, name, i+1, int64(1)<<40)
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	authed := r.Group("/api", s.requireAuth)
	authed.GET("/me", s.handleMe)
	authed.PATCH("/me/status", s.handleSetStatus)
	authed.GET("/users", s.handleUsers)
	authed.GET("/channels", s.handleChannels)
	authed.PATCH("/channels/:id/topic", s.handleSetTopic)
	authed.POST("/dms/:userId", s.handleOpenDM)
	authed.POST("/groups", s.handleCreateGroup)
	return s, r
}

func TestChannelTopic(t *testing.T) {
	s, r := topicStatusServer(t)

	var textID, voiceID int64
	if err := s.db.QueryRow(`SELECT id FROM channels WHERE type = 'text' AND name = 'general'`).Scan(&textID); err != nil {
		t.Fatalf("general text: %v", err)
	}
	if err := s.db.QueryRow(`SELECT id FROM channels WHERE type = 'voice' AND name = 'general'`).Scan(&voiceID); err != nil {
		t.Fatalf("general voice: %v", err)
	}

	c := &client{hub: s.hub, userID: 2, username: "bob", send: make(chan []byte, 8)}
	s.hub.register(c)
	defer s.hub.unregister(c)
	<-c.send

	w := s.request(r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/topic", textID), `{"topic":"  ship\nit\tfast  "}`)
	if w.Code != http.StatusOK {
		t.Fatalf("set topic: %d %s", w.Code, w.Body)
	}
	var ch Channel
	if err := json.Unmarshal(w.Body.Bytes(), &ch); err != nil || ch.Topic != "ship it fast" {
		t.Fatalf("unexpected channel response: %s", w.Body)
	}

	var ev event
	if err := json.Unmarshal(<-c.send, &ev); err != nil || ev.Type != "channel" || ev.Channel == nil || ev.Channel.Topic != "ship it fast" {
		t.Fatalf("expected channel WS broadcast with topic, got %+v", ev)
	}

	w = s.request(r, "bob", "GET", "/api/channels", "")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"topic":"ship it fast"`) {
		t.Fatalf("topic missing in GET /channels: %d %s", w.Code, w.Body)
	}

	w = s.request(r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/topic", textID), `{"topic":"   "}`)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), `"topic"`) {
		t.Fatalf("clear topic failed: %d %s", w.Code, w.Body)
	}
	<-c.send

	tooLong := strings.Repeat("a", maxTopicRunes+1)
	if w := s.request(r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/topic", textID), fmt.Sprintf(`{"topic":%q}`, tooLong)); w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on long topic, got %d", w.Code)
	}

	if w := s.request(r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/topic", voiceID), `{"topic":"nope"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on voice channel topic, got %d", w.Code)
	}

	w = s.request(r, "ana", "POST", "/api/dms/2", "")
	var dm Channel
	if err := json.Unmarshal(w.Body.Bytes(), &dm); err != nil || dm.ID == 0 {
		t.Fatalf("open dm: %d %s", w.Code, w.Body)
	}
	if w := s.request(r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/topic", dm.ID), `{"topic":"nope"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on dm topic, got %d", w.Code)
	}

	w = s.request(r, "ana", "POST", "/api/groups", `{"userIds":[2,3]}`)
	var grp Channel
	if err := json.Unmarshal(w.Body.Bytes(), &grp); err != nil || grp.ID == 0 {
		t.Fatalf("create group: %d %s", w.Code, w.Body)
	}
	if w := s.request(r, "bob", "PATCH", fmt.Sprintf("/api/channels/%d/topic", grp.ID), `{"topic":"group planning"}`); w.Code != http.StatusOK {
		t.Fatalf("group topic failed: %d %s", w.Code, w.Body)
	}
	s.db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (4, 'dan', 'x', 0)`)
	s.db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('dan', 4, ?)`, int64(1)<<40)
	if w := s.request(r, "dan", "PATCH", fmt.Sprintf("/api/channels/%d/topic", grp.ID), `{"topic":"intrude"}`); w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-member group topic, got %d", w.Code)
	}
}

func TestUserStatus(t *testing.T) {
	s, r := topicStatusServer(t)

	c := &client{hub: s.hub, userID: 2, username: "bob", send: make(chan []byte, 8)}
	s.hub.register(c)
	defer s.hub.unregister(c)
	<-c.send

	w := s.request(r, "ana", "PATCH", "/api/me/status", `{"status":"  digging\nto the core  "}`)
	if w.Code != http.StatusOK {
		t.Fatalf("set status: %d %s", w.Code, w.Body)
	}
	var u User
	if err := json.Unmarshal(w.Body.Bytes(), &u); err != nil || u.Status != "digging to the core" {
		t.Fatalf("unexpected status response: %s", w.Body)
	}

	var ev event
	if err := json.Unmarshal(<-c.send, &ev); err != nil || ev.Type != "presence" {
		t.Fatalf("expected presence WS broadcast, got %+v", ev)
	}
	found := false
	for _, ru := range ev.Roster {
		if ru.Username == "ana" && ru.Status == "digging to the core" {
			found = true
		}
	}
	if !found {
		t.Fatalf("updated status missing from presence roster: %+v", ev.Roster)
	}

	w = s.request(r, "ana", "GET", "/api/me", "")
	if !strings.Contains(w.Body.String(), `"status":"digging to the core"`) {
		t.Fatalf("status missing in GET /me: %s", w.Body)
	}
	w = s.request(r, "bob", "GET", "/api/users", "")
	if !strings.Contains(w.Body.String(), `"status":"digging to the core"`) {
		t.Fatalf("status missing in GET /users: %s", w.Body)
	}

	w = s.request(r, "ana", "PATCH", "/api/me/status", `{"status":"🚀 shipping :partyblob:"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("set emoji status: %d %s", w.Code, w.Body)
	}
	var emojiUser User
	if err := json.Unmarshal(w.Body.Bytes(), &emojiUser); err != nil || emojiUser.Status != "🚀 shipping :partyblob:" {
		t.Fatalf("unexpected emoji status response: %s", w.Body)
	}
	if err := json.Unmarshal(<-c.send, &ev); err != nil || ev.Type != "presence" {
		t.Fatalf("expected presence WS broadcast for emoji status, got %+v", ev)
	}
	foundEmoji := false
	for _, ru := range ev.Roster {
		if ru.Username == "ana" && ru.Status == "🚀 shipping :partyblob:" {
			foundEmoji = true
		}
	}
	if !foundEmoji {
		t.Fatalf("emoji status missing from presence roster: %+v", ev.Roster)
	}

	maxEmojis := strings.Repeat("🚀", maxStatusRunes)
	if w := s.request(r, "ana", "PATCH", "/api/me/status", fmt.Sprintf(`{"status":%q}`, maxEmojis)); w.Code != http.StatusOK {
		t.Fatalf("expected 200 on %d emoji runes, got %d %s", maxStatusRunes, w.Code, w.Body)
	}
	<-c.send

	tooManyEmojis := strings.Repeat("🚀", maxStatusRunes+1)
	if w := s.request(r, "ana", "PATCH", "/api/me/status", fmt.Sprintf(`{"status":%q}`, tooManyEmojis)); w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on %d emoji runes, got %d", maxStatusRunes+1, w.Code)
	}

	w = s.request(r, "ana", "PATCH", "/api/me/status", `{"status":""}`)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), `"status"`) {
		t.Fatalf("clear status failed: %d %s", w.Code, w.Body)
	}
	<-c.send

	tooLong := strings.Repeat("x", maxStatusRunes+1)
	if w := s.request(r, "ana", "PATCH", "/api/me/status", fmt.Sprintf(`{"status":%q}`, tooLong)); w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on long status, got %d", w.Code)
	}
}

func TestMigrateExistingDBSafe(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy-main.db")
	rawDB, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatalf("open legacy db: %v", err)
	}
	legacySchema := `
	CREATE TABLE users (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		username TEXT NOT NULL UNIQUE,
		pass_hash TEXT NOT NULL,
		created_at INTEGER NOT NULL
	);
	CREATE TABLE sessions (
		id TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL,
		expires_at INTEGER NOT NULL
	);
	CREATE TABLE channels (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		type TEXT NOT NULL,
		name TEXT NOT NULL,
		position INTEGER NOT NULL,
		created_at INTEGER NOT NULL,
		permanent INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE messages (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		channel_id INTEGER NOT NULL,
		user_id INTEGER NOT NULL,
		body TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		edited_at INTEGER,
		preview TEXT,
		reply_to_id INTEGER,
		thread_root_id INTEGER
	);`
	if _, err := rawDB.Exec(legacySchema); err != nil {
		t.Fatalf("seed legacy schema: %v", err)
	}
	pwHash := hashPassword("password123")
	if _, err := rawDB.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (1, 'ana', ?, 100), (2, 'bob', ?, 101)`, pwHash, pwHash); err != nil {
		t.Fatalf("seed legacy users: %v", err)
	}
	if _, err := rawDB.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('ana', 1, ?)`, int64(1)<<40); err != nil {
		t.Fatalf("seed legacy session: %v", err)
	}
	if _, err := rawDB.Exec(`INSERT INTO channels (id, type, name, position, created_at, permanent) VALUES (1, 'text', 'general', 0, 100, 1), (2, 'text', 'ops', 1, 101, 0)`); err != nil {
		t.Fatalf("seed legacy channels: %v", err)
	}
	if _, err := rawDB.Exec(`INSERT INTO messages (id, channel_id, user_id, body, created_at) VALUES (1, 1, 1, 'existing message', 102)`); err != nil {
		t.Fatalf("seed legacy messages: %v", err)
	}
	rawDB.Close()

	db := OpenDB(path)
	var nullUsers, nullChannels, msgCount int
	if err := db.QueryRow(`SELECT COUNT(*) FROM users WHERE status IS NULL`).Scan(&nullUsers); err != nil || nullUsers != 0 {
		t.Fatalf("unexpected NULL user statuses after migration: count=%d err=%v", nullUsers, err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM channels WHERE topic IS NULL`).Scan(&nullChannels); err != nil || nullChannels != 0 {
		t.Fatalf("unexpected NULL channel topics after migration: count=%d err=%v", nullChannels, err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM messages WHERE body = 'existing message'`).Scan(&msgCount); err != nil || msgCount != 1 {
		t.Fatalf("existing message lost after migration: count=%d err=%v", msgCount, err)
	}

	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	s := &Server{cfg: cfg, db: db, hub: newHub(db)}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.POST("/api/login", s.handleLogin)
	authed := r.Group("/api", s.requireAuth)
	authed.GET("/me", s.handleMe)
	authed.PATCH("/me/status", s.handleSetStatus)
	authed.GET("/channels", s.handleChannels)
	authed.PATCH("/channels/:id/topic", s.handleSetTopic)

	if w := s.request(r, "ana", "PATCH", "/api/me/status", `{"status":"on call"}`); w.Code != http.StatusOK {
		t.Fatalf("set status on migrated db: %d %s", w.Code, w.Body)
	}
	if w := s.request(r, "ana", "PATCH", "/api/channels/2/topic", `{"topic":"incident triage"}`); w.Code != http.StatusOK {
		t.Fatalf("set topic on migrated db: %d %s", w.Code, w.Body)
	}
	db.Close()

	db2 := OpenDB(path)
	defer db2.Close()
	s2 := &Server{cfg: cfg, db: db2, hub: newHub(db2)}
	r2 := gin.New()
	r2.POST("/api/login", s2.handleLogin)
	authed2 := r2.Group("/api", s2.requireAuth)
	authed2.GET("/channels", s2.handleChannels)

	w := s2.request(r2, "", "POST", "/api/login", `{"username":"ana","password":"password123"}`)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"status":"on call"`) {
		t.Fatalf("login after re-migration missing status: %d %s", w.Code, w.Body)
	}
	w = s2.request(r2, "ana", "GET", "/api/channels", "")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"topic":"incident triage"`) {
		t.Fatalf("channels after re-migration missing topic: %d %s", w.Code, w.Body)
	}
}
