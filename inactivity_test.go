package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func inactivityTestServer(t *testing.T) (*Server, *gin.Engine) {
	t.Helper()
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	db := OpenDB(filepath.Join(t.TempDir(), "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{cfg: cfg, db: db, hub: newHub(db), previews: newPreviewer(t.TempDir(), false)}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	api := r.Group("/api")
	api.POST("/claim", s.handleClaim)
	api.POST("/login", s.handleLogin)
	authed := api.Group("", s.requireAuth)
	authed.GET("/me", s.handleMe)
	authed.GET("/users", s.handleUsers)
	authed.GET("/channels", s.handleChannels)
	authed.POST("/dms/:userId", s.handleOpenDM)
	authed.POST("/groups", s.handleCreateGroup)
	authed.POST("/channels/:id/messages", s.handleSendMessage)
	authed.GET("/search", s.handleSearch)
	return s, r
}

func TestInactivityAfterFourWeeksAndLoginReset(t *testing.T) {
	s, r := inactivityTestServer(t)
	now := time.Now()
	nowUnix := now.Unix()

	s.db.Exec(
		`INSERT INTO users (id, username, pass_hash, created_at, last_login_at, inactive) VALUES (1, 'ana', ?, ?, ?, 0)`,
		hashPassword("password123"), nowUnix, nowUnix,
	)
	s.db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('ana', 1, ?)`, now.Add(sessionTTL).Unix())
	s.db.Exec(`INSERT INTO invites (token, created_by, expires_at) VALUES ('inv1', 1, ?)`, now.Add(inviteTTL).Unix())

	w := s.request(r, "", "POST", "/api/claim", `{"token":"inv1","username":"bob","password":"password123"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("claim failed: %d %s", w.Code, w.Body)
	}
	var bobCookie *http.Cookie
	for _, ck := range w.Result().Cookies() {
		if ck.Name == cookieName {
			bobCookie = ck
		}
	}
	if bobCookie == nil {
		t.Fatal("claim did not set session cookie")
	}

	var bobID, lastLogin int64
	var inactive int
	if err := s.db.QueryRow(`SELECT id, last_login_at, inactive FROM users WHERE username = 'bob'`).Scan(&bobID, &lastLogin, &inactive); err != nil {
		t.Fatalf("query bob: %v", err)
	}
	if lastLogin < nowUnix-5 || inactive != 0 {
		t.Fatalf("unexpected bob state after claim: lastLogin=%d inactive=%d", lastLogin, inactive)
	}

	days27 := now.Add(-27 * 24 * time.Hour).Unix()
	s.db.Exec(`UPDATE users SET last_login_at = ? WHERE id = ?`, days27, bobID)
	n, err := s.hub.syncInactive(now)
	if err != nil || n != 0 {
		t.Fatalf("27 days should stay active: n=%d err=%v", n, err)
	}

	days28 := now.Add(-inactivityTTL).Unix()
	s.db.Exec(`UPDATE users SET last_login_at = ? WHERE id = ?`, days28, bobID)
	n, err = s.hub.syncInactive(now)
	if err != nil || n != 1 {
		t.Fatalf("28 days should mark inactive: n=%d err=%v", n, err)
	}

	req := httptest.NewRequest("GET", "/api/me", nil)
	req.AddCookie(bobCookie)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("stale cookie for inactive user should fail: got %d %s", rec.Code, rec.Body)
	}

	w = s.request(r, "ana", "GET", "/api/users", "")
	if w.Code != http.StatusOK {
		t.Fatalf("GET /users: %d %s", w.Code, w.Body)
	}
	var list []userSummary
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatalf("unmarshal users: %v", err)
	}
	byName := map[string]userSummary{}
	for _, u := range list {
		byName[u.Username] = u
	}
	if byName["ana"].Inactive {
		t.Fatalf("ana should be active: %+v", byName["ana"])
	}
	if !byName["bob"].Inactive {
		t.Fatalf("bob should be inactive: %+v", byName["bob"])
	}

	anaClient := &client{hub: s.hub, userID: 1, username: "ana", send: make(chan []byte, 8)}
	s.hub.register(anaClient)
	defer s.hub.unregister(anaClient)
	<-anaClient.send

	w = s.request(r, "", "POST", "/api/login", `{"username":"bob","password":"password123"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("bob login failed: %d %s", w.Code, w.Body)
	}
	var loggedIn User
	if err := json.Unmarshal(w.Body.Bytes(), &loggedIn); err != nil || loggedIn.Inactive {
		t.Fatalf("login response should clear inactive: %s", w.Body)
	}
	var freshCookie *http.Cookie
	for _, ck := range w.Result().Cookies() {
		if ck.Name == cookieName {
			freshCookie = ck
		}
	}
	if freshCookie == nil {
		t.Fatal("login did not issue fresh session cookie")
	}

	var ev event
	if err := json.Unmarshal(<-anaClient.send, &ev); err != nil || ev.Type != "presence" {
		t.Fatalf("expected presence broadcast on returning login, got %+v", ev)
	}
	foundActiveBob := false
	for _, ru := range ev.Roster {
		if ru.Username == "bob" && !ru.Inactive {
			foundActiveBob = true
		}
	}
	if !foundActiveBob {
		t.Fatalf("bob should be active in presence roster: %+v", ev.Roster)
	}

	if err := s.db.QueryRow(`SELECT last_login_at, inactive FROM users WHERE id = ?`, bobID).Scan(&lastLogin, &inactive); err != nil {
		t.Fatalf("query bob after login: %v", err)
	}
	if inactive != 0 || lastLogin < nowUnix-5 {
		t.Fatalf("bob db state not reset on login: lastLogin=%d inactive=%d", lastLogin, inactive)
	}

	req = httptest.NewRequest("GET", "/api/me", nil)
	req.AddCookie(freshCookie)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("fresh session after login failed: %d %s", rec.Code, rec.Body)
	}
}

func TestInactivityMigrationBackfill(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	raw, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatalf("open legacy db: %v", err)
	}
	legacySchema := `
	CREATE TABLE users (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		username TEXT NOT NULL UNIQUE,
		pass_hash TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		status TEXT NOT NULL DEFAULT ''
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
		topic TEXT NOT NULL DEFAULT '',
		position INTEGER NOT NULL,
		created_at INTEGER NOT NULL,
		permanent INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE messages (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		channel_id INTEGER NOT NULL,
		user_id INTEGER NOT NULL,
		body TEXT NOT NULL,
		created_at INTEGER NOT NULL
	);
	CREATE TABLE read_state (
		user_id INTEGER NOT NULL,
		channel_id INTEGER NOT NULL,
		last_read_message_id INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL,
		PRIMARY KEY (user_id, channel_id)
	);`
	if _, err := raw.Exec(legacySchema); err != nil {
		t.Fatalf("seed legacy schema: %v", err)
	}

	now := time.Now()
	d := func(days int) int64 { return now.Add(-time.Duration(days) * 24 * time.Hour).Unix() }

	raw.Exec(`INSERT INTO channels (id, type, name, position, created_at, permanent) VALUES (1, 'text', 'general', 0, ?, 1)`, d(90))
	raw.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES
		(1, 'active_sess', 'x', ?),
		(2, 'active_msg', 'x', ?),
		(3, 'active_read', 'x', ?),
		(4, 'stale', 'x', ?),
		(5, 'never_active', 'x', ?),
		(6, 'fresh_signup', 'x', ?)`,
		d(60), d(60), d(60), d(60), d(50), d(10),
	)
	raw.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('s1', 1, ?)`, now.Add(25*24*time.Hour).Unix())
	raw.Exec(`INSERT INTO messages (id, channel_id, user_id, body, created_at) VALUES (1, 1, 2, 'hi', ?), (2, 1, 4, 'old', ?)`, d(3), d(40))
	raw.Exec(`INSERT INTO read_state (user_id, channel_id, last_read_message_id, updated_at) VALUES (3, 1, 1, ?)`, d(2))
	raw.Close()

	db := OpenDB(path)
	h := newHub(db)
	marked, err := h.syncInactive(now)
	if err != nil {
		t.Fatalf("syncInactive: %v", err)
	}
	if marked != 2 {
		t.Fatalf("expected 2 inactive users (stale, never_active), marked %d", marked)
	}

	wantInactive := map[string]bool{
		"active_sess":  false,
		"active_msg":   false,
		"active_read":  false,
		"stale":        true,
		"never_active": true,
		"fresh_signup": false,
	}
	for name, want := range wantInactive {
		var lastLogin int64
		var inact int
		if err := db.QueryRow(`SELECT last_login_at, inactive FROM users WHERE username = ?`, name).Scan(&lastLogin, &inact); err != nil {
			t.Fatalf("scan %s: %v", name, err)
		}
		if lastLogin <= 0 {
			t.Fatalf("%s last_login_at not backfilled: %d", name, lastLogin)
		}
		if (inact != 0) != want {
			t.Fatalf("%s inactive=%v, want %v (last_login_at=%d)", name, inact != 0, want, lastLogin)
		}
	}
	db.Close()

	db2 := OpenDB(path)
	defer db2.Close()
	var staleInactive int
	if err := db2.QueryRow(`SELECT inactive FROM users WHERE username = 'stale'`).Scan(&staleInactive); err != nil || staleInactive != 1 {
		t.Fatalf("stale inactive flag lost on reopen: inactive=%d err=%v", staleInactive, err)
	}
}

func TestInactivityBotLifecycle(t *testing.T) {
	s, r := inactivityTestServer(t)
	now := time.Now()
	nowUnix := now.Unix()

	s.db.Exec(
		`INSERT INTO users (id, username, pass_hash, created_at, last_login_at, inactive) VALUES (1, 'ana', ?, ?, ?, 0)`,
		hashPassword("password123"), nowUnix, nowUnix,
	)
	tok, err := createBotToken(s.db, "intern")
	if err != nil {
		t.Fatalf("createBotToken: %v", err)
	}

	var botID, lastLogin int64
	if err := s.db.QueryRow(`SELECT id, last_login_at FROM users WHERE username = 'intern'`).Scan(&botID, &lastLogin); err != nil {
		t.Fatalf("query bot: %v", err)
	}
	if lastLogin < nowUnix-5 {
		t.Fatalf("new bot missing last_login_at: %d", lastLogin)
	}

	botClient := &client{hub: s.hub, userID: botID, username: "intern", send: make(chan []byte, 8)}
	s.hub.register(botClient)
	<-botClient.send

	oldTime := now.Add(-35 * 24 * time.Hour).Unix()
	s.db.Exec(`UPDATE users SET last_login_at = ? WHERE id = ?`, oldTime, botID)
	n, err := s.hub.syncInactive(now)
	if err != nil || n != 0 {
		t.Fatalf("online bot should not be marked inactive: n=%d err=%v", n, err)
	}
	if err := s.db.QueryRow(`SELECT last_login_at FROM users WHERE id = ?`, botID).Scan(&lastLogin); err != nil || lastLogin < nowUnix-5 {
		t.Fatalf("online bot last_login_at should refresh: %d err=%v", lastLogin, err)
	}

	s.hub.unregister(botClient)
	s.db.Exec(`UPDATE users SET last_login_at = ? WHERE id = ?`, oldTime, botID)
	n, err = s.hub.syncInactive(now)
	if err != nil || n != 1 {
		t.Fatalf("offline bot after 35 days should be marked inactive: n=%d err=%v", n, err)
	}

	anaClient := &client{hub: s.hub, userID: 1, username: "ana", send: make(chan []byte, 8)}
	s.hub.register(anaClient)
	defer s.hub.unregister(anaClient)
	<-anaClient.send

	req := httptest.NewRequest("GET", "/api/me", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("bot bearer auth should reactivate: %d %s", rec.Code, rec.Body)
	}
	if strings.Contains(rec.Body.String(), `"inactive":true`) {
		t.Fatalf("reactivated bot /me should not be inactive: %s", rec.Body)
	}

	var ev event
	if err := json.Unmarshal(<-anaClient.send, &ev); err != nil || ev.Type != "presence" {
		t.Fatalf("expected presence broadcast on bot reactivation, got %+v", ev)
	}
	botActive := false
	for _, ru := range ev.Roster {
		if ru.Username == "intern" && !ru.Inactive {
			botActive = true
		}
	}
	if !botActive {
		t.Fatalf("intern should be active in presence roster: %+v", ev.Roster)
	}
}

func TestInactiveUserHistoricalContextPreserved(t *testing.T) {
	s, r := inactivityTestServer(t)
	now := time.Now()
	nowUnix := now.Unix()
	for i, name := range []string{"ana", "bob", "cat"} {
		s.db.Exec(
			`INSERT INTO users (id, username, pass_hash, created_at, last_login_at, inactive) VALUES (?, ?, 'x', ?, ?, 0)`,
			i+1, name, nowUnix, nowUnix,
		)
		s.db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`, name, i+1, now.Add(sessionTTL).Unix())
	}

	generalID := s.channelID(t, "general")
	if w := s.request(r, "bob", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), `{"body":"historical archive note"}`); w.Code != http.StatusOK {
		t.Fatalf("bob send message: %d %s", w.Code, w.Body)
	}
	if w := s.request(r, "ana", "POST", "/api/dms/2", ""); w.Code != http.StatusOK {
		t.Fatalf("open dm: %d %s", w.Code, w.Body)
	}
	if w := s.request(r, "ana", "POST", "/api/groups", `{"userIds":[2,3]}`); w.Code != http.StatusOK {
		t.Fatalf("create group: %d %s", w.Code, w.Body)
	}

	s.db.Exec(`UPDATE users SET last_login_at = ? WHERE id = 2`, now.Add(-30*24*time.Hour).Unix())
	if n, err := s.hub.syncInactive(now); err != nil || n != 1 {
		t.Fatalf("mark bob inactive: n=%d err=%v", n, err)
	}

	w := s.request(r, "ana", "GET", "/api/channels", "")
	if w.Code != http.StatusOK {
		t.Fatalf("GET /channels: %d %s", w.Code, w.Body)
	}
	var channels []Channel
	if err := json.Unmarshal(w.Body.Bytes(), &channels); err != nil {
		t.Fatalf("unmarshal channels: %v", err)
	}
	var hasDM, hasGroupWithBob bool
	for _, ch := range channels {
		if ch.Type == "dm" && ch.Name == "bob" {
			hasDM = true
		}
		if ch.Type == "group" {
			for _, id := range ch.Members {
				if id == 2 {
					hasGroupWithBob = true
				}
			}
		}
	}
	if !hasDM || !hasGroupWithBob {
		t.Fatalf("historical DM or group lost for inactive bob: hasDM=%v hasGroupWithBob=%v", hasDM, hasGroupWithBob)
	}

	w = s.request(r, "ana", "GET", "/api/search?author=bob&q=archive", "")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "historical archive note") {
		t.Fatalf("search by inactive author failed: %d %s", w.Code, w.Body)
	}
}
