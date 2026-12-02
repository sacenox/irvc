package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

func botTestServer(t *testing.T) (*Server, *gin.Engine) {
	t.Helper()
	t.Setenv("IRVC_TRUSTED_USERS", "")
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	db := OpenDB(filepath.Join(t.TempDir(), "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{cfg: cfg, db: db, hub: newHub(db), previews: newPreviewer(t.TempDir(), false)}
	db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (1, 'ana', ?, 0)`, hashPassword("password123"))
	db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('ana', 1, ?)`, int64(1)<<40)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	api := r.Group("/api")
	api.POST("/login", s.handleLogin)
	authed := api.Group("", s.requireAuth)
	authed.GET("/me", s.handleMe)
	authed.GET("/channels", s.handleChannels)
	authed.POST("/channels/:id/messages", s.handleSendMessage)
	authed.GET("/ws", s.handleWS)
	return s, r
}

func TestBotTokenLifecycleAndAuth(t *testing.T) {
	s, r := botTestServer(t)

	if _, err := createBotToken(s.db, "x"); err == nil {
		t.Fatal("expected short username error")
	}
	if _, err := createBotToken(s.db, "ana"); err == nil {
		t.Fatal("expected error for existing human user")
	}

	tok1, err := createBotToken(s.db, "intern")
	if err != nil {
		t.Fatalf("createBotToken: %v", err)
	}
	if !strings.HasPrefix(tok1, botTokenPrefix) {
		t.Fatalf("token %q missing prefix %q", tok1, botTokenPrefix)
	}
	tok2, err := createBotToken(s.db, "intern")
	if err != nil {
		t.Fatalf("second createBotToken: %v", err)
	}
	if tok1 == tok2 {
		t.Fatal("expected unique tokens")
	}

	bots, err := listBots(s.db)
	if err != nil {
		t.Fatalf("listBots: %v", err)
	}
	if len(bots) != 1 || bots[0].Username != "intern" || bots[0].Tokens != 2 {
		t.Fatalf("unexpected bots: %+v", bots)
	}

	req := httptest.NewRequest("POST", "/api/login", strings.NewReader(`{"username":"intern","password":""}`))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("bot password login: want 401, got %d", w.Code)
	}

	req = httptest.NewRequest("GET", "/api/me", nil)
	req.Header.Set("Authorization", "Bearer "+tok1)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"username":"intern"`) {
		t.Fatalf("bearer /api/me: %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("GET", "/api/me", nil)
	req.Header.Set("Authorization", "Bearer invalid")
	req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("invalid bearer with cookie: want 401, got %d", w.Code)
	}

	n, err := revokeBotTokens(s.db, "intern")
	if err != nil || n != 2 {
		t.Fatalf("revokeBotTokens: n=%d err=%v", n, err)
	}

	req = httptest.NewRequest("GET", "/api/me", nil)
	req.Header.Set("Authorization", "Bearer "+tok1)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("revoked bearer /api/me: want 401, got %d", w.Code)
	}
}

func TestBotWebSocketAndMessages(t *testing.T) {
	s, r := botTestServer(t)
	tok, err := createBotToken(s.db, "intern")
	if err != nil {
		t.Fatalf("createBotToken: %v", err)
	}

	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/ws"
	hdr := http.Header{"Authorization": []string{"Bearer " + tok}}
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, hdr)
	if err != nil {
		t.Fatalf("dial ws with bearer: %v", err)
	}
	t.Cleanup(func() { conn.Close() })

	var presence event
	if err := conn.ReadJSON(&presence); err != nil {
		t.Fatalf("read presence: %v", err)
	}
	if presence.Type != "presence" {
		t.Fatalf("first event: want presence, got %q", presence.Type)
	}

	generalID := s.channelID(t, "general")
	w := s.request(r, "ana", "POST", "/api/channels/"+strconv.FormatInt(generalID, 10)+"/messages", `{"body":"hey @intern"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("ana send: %d %s", w.Code, w.Body.String())
	}

	var gotMessage bool
	for i := 0; i < 4; i++ {
		var ev event
		if err := conn.ReadJSON(&ev); err != nil {
			t.Fatalf("read event: %v", err)
		}
		if ev.Type == "message" && ev.Message != nil && ev.Message.Body == "hey @intern" {
			gotMessage = true
			break
		}
	}
	if !gotMessage {
		t.Fatal("bot ws did not receive channel message")
	}
}

func TestBotCommandCLI(t *testing.T) {
	db := OpenDB(filepath.Join(t.TempDir(), "t.db"))
	t.Cleanup(func() { db.Close() })

	var buf bytes.Buffer
	if err := runBotCommand(db, []string{"list"}, &buf); err != nil {
		t.Fatalf("list empty: %v", err)
	}
	if strings.TrimSpace(buf.String()) != "no bots" {
		t.Fatalf("unexpected list output: %q", buf.String())
	}

	buf.Reset()
	if err := runBotCommand(db, []string{"create", "intern"}, &buf); err != nil {
		t.Fatalf("create: %v", err)
	}
	if !strings.Contains(buf.String(), "token: irvc_") {
		t.Fatalf("unexpected create output: %q", buf.String())
	}

	buf.Reset()
	if err := runBotCommand(db, []string{"list"}, &buf); err != nil {
		t.Fatalf("list: %v", err)
	}
	if strings.TrimSpace(buf.String()) != "intern\t1 tokens" {
		t.Fatalf("unexpected list output: %q", buf.String())
	}

	buf.Reset()
	if err := runBotCommand(db, []string{"revoke", "intern"}, &buf); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if strings.TrimSpace(buf.String()) != "revoked 1 tokens for intern" {
		t.Fatalf("unexpected revoke output: %q", buf.String())
	}
}
