package main

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

func dialWS(t *testing.T, srv *httptest.Server, ck *http.Cookie) *websocket.Conn {
	t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial(
		"ws"+strings.TrimPrefix(srv.URL, "http")+"/api/v1/ws",
		http.Header{"Cookie": {ck.Name + "=" + ck.Value}},
	)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

func (h *hub) connections(userID int64) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients[userID])
}

func TestLogoutClosesOnlyThatSession(t *testing.T) {
	s, r, _, _ := recoveryTestServer(t, false)
	srv := httptest.NewServer(r)
	defer srv.Close()
	first := loginCookie(t, r, "ana", "password123")
	second := loginCookie(t, r, "ana", "password123")
	conn := dialWS(t, srv, first)
	dialWS(t, srv, second)
	waitFor(t, "both connections", func() bool { return s.hub.connections(1) == 2 })

	req := httptest.NewRequest("POST", "/api/v1/logout", nil)
	req.AddCookie(first)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("logout: %d %s", w.Code, w.Body.String())
	}
	waitFor(t, "logged out connection to close", func() bool { return s.hub.connections(1) == 1 })
	conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			if strings.Contains(err.Error(), "timeout") {
				t.Fatal("logged out connection stayed open")
			}
			break
		}
	}
}

func TestRecoveryByCodeClosesConnectionsAndDropsEmail(t *testing.T) {
	s, r, _, _ := recoveryTestServer(t, true)
	srv := httptest.NewServer(r)
	defer srv.Close()
	dialWS(t, srv, loginCookie(t, r, "ana", "password123"))
	dialWS(t, srv, loginCookie(t, r, "bob", "bobpass123"))
	waitFor(t, "connections", func() bool { return s.hub.connections(1) == 1 && s.hub.connections(2) == 1 })
	s.db.Exec(`UPDATE users SET recovery_email = 'ana@example.com', recovery_code_hash = ? WHERE id = 1`, hashRecoveryToken("ABCDE"))

	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/recover/code",
		strings.NewReader(`{"username":"ana","code":"ABCDE","password":"newpassword1"}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("recover: %d %s", w.Code, w.Body.String())
	}
	waitFor(t, "old connection to close", func() bool { return s.hub.connections(1) == 0 })
	if s.hub.connections(2) != 1 {
		t.Fatal("another user's connection must stay open")
	}
	var email string
	s.db.QueryRow(`SELECT recovery_email FROM users WHERE id = 1`).Scan(&email)
	if email != "" {
		t.Fatalf("recovery email must be dropped, got %q", email)
	}
}

func TestJSONBodyLimit(t *testing.T) {
	_, r, _, _ := recoveryTestServer(t, false)
	body := `{"username":"ana","password":"` + strings.Repeat("a", maxJSONBody) + `"}`
	for _, tc := range []struct {
		name string
		body io.Reader
		want int
	}{
		{"declared length", strings.NewReader(body), http.StatusRequestEntityTooLarge},
		{"chunked", io.MultiReader(strings.NewReader(body)), http.StatusBadRequest},
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/login", tc.body))
		if w.Code != tc.want {
			t.Fatalf("%s: want %d, got %d", tc.name, tc.want, w.Code)
		}
	}
}

func TestUploadsMayExceedJSONLimit(t *testing.T) {
	s, r := mediaTestServer(t, 4<<20)
	if w := uploadFileReq(t, s, r, "ana", "big.bin", make([]byte, 2<<20)); w.Code != http.StatusOK {
		t.Fatalf("upload: %d %s", w.Code, w.Body.String())
	}
}

func TestRequestLogOmitsPrivateData(t *testing.T) {
	var out bytes.Buffer
	r := gin.New()
	r.Use(gin.LoggerWithConfig(gin.LoggerConfig{Formatter: formatRequestLog, Output: &out}))
	for _, path := range []string{"/api/v1/search?q=topsecret", "/api/invites/topsecret", "/api/v1/invites/topsecret", "/join?token=topsecret"} {
		r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path, nil))
	}
	if strings.Contains(out.String(), "topsecret") || strings.Count(out.String(), "\n") != 4 {
		t.Fatalf("unexpected log:\n%s", out.String())
	}
}

func TestClaimUnderConcurrentWrites(t *testing.T) {
	s, r, _, _ := recoveryTestServer(t, false)
	s.claimLimiter = nil
	stop := make(chan struct{})
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			for {
				select {
				case <-stop:
					return
				default:
					s.db.Exec(`UPDATE users SET status = 'x' WHERE id = 2`)
				}
			}
		})
	}
	defer wg.Wait()
	defer close(stop)
	claim := func(token, name string) *httptest.ResponseRecorder {
		s.db.Exec(`INSERT INTO invites (token, expires_at) VALUES (?, ?)`, token, time.Now().Add(time.Hour).Unix())
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/claim",
			strings.NewReader(fmt.Sprintf(`{"token":%q,"username":%q,"password":"password123"}`, token, name))))
		return w
	}
	for i := range 8 {
		if w := claim(fmt.Sprintf("t%d", i), fmt.Sprintf("user%d", i)); w.Code != http.StatusOK {
			t.Fatalf("claim %d: %d %s", i, w.Code, w.Body.String())
		}
	}
	if w := claim("dup", "ANA"); w.Code != http.StatusConflict {
		t.Fatalf("name differing only in case: want 409, got %d", w.Code)
	}
	if _, err := createBotToken(s.db, "Bob"); err == nil {
		t.Fatal("bot name differing only in case must be refused")
	}
}

func TestVoiceStateRequiresMembership(t *testing.T) {
	s, _ := groupServer(t)
	var dm Channel
	s.db.Exec(`INSERT INTO channels (type, name, position, created_at) VALUES ('dm', ?, 0, 0)`, dmName(1, 2))
	s.db.QueryRow(`SELECT id FROM channels WHERE type = 'dm'`).Scan(&dm.ID)
	_, users, err := channelUsers(s.db, dm.ID)
	if err != nil || len(users) != 2 {
		t.Fatalf("dm users: %v %v", users, err)
	}
	member, outsider := testClient(s.hub, users[0], "member"), testClient(s.hub, 3, "outsider")
	s.hub.joinVoice(outsider, dm.ID, false, false)
	if s.hub.voiceOccupied(dm.ID) {
		t.Fatal("outsider appeared in a dm call")
	}
	s.hub.joinVoice(member, dm.ID, false, false)
	if !s.hub.voiceOccupied(dm.ID) {
		t.Fatal("member must be able to join")
	}
	s.hub.joinVoice(member, 0, false, false)
	if s.hub.voiceOccupied(dm.ID) {
		t.Fatal("member must be able to leave")
	}
}

func TestDeletedMessagesDropUnlinkedMedia(t *testing.T) {
	s, r := groupServer(t)
	s.cfg.MediaDir = t.TempDir()
	general := s.channelID(t, "general")
	file := func(name string) string {
		if err := os.WriteFile(filepath.Join(s.cfg.MediaDir, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
		return "![a](/api/media/" + name + ")"
	}
	exists := func(name string) bool {
		_, err := os.Stat(filepath.Join(s.cfg.MediaDir, name))
		return err == nil
	}
	var author string
	s.db.QueryRow(`SELECT username FROM users WHERE id = 1`).Scan(&author)
	root := s.send(t, r, author, general, file("root.png")+file("shared.png")+file("emoji.png")+" [z](/api/v1/media/file.tar.gz)")
	file("file.tar.gz")
	s.sendThreadReply(t, r, author, general, root, file("reply.png"))
	s.db.Exec(`UPDATE messages SET preview = '{"kind":"card","image":"/api/media/thumb.png"}' WHERE id = ?`, root)
	file("thumb.png")
	s.send(t, r, author, general, "again ![a](/api/media/shared.png)")
	s.db.Exec(`INSERT INTO emojis (name, media_name, created_at) VALUES ('e', 'emoji.png', 0)`)

	s.want(t, r, http.StatusNoContent, author, "DELETE", fmt.Sprintf("/api/messages/%d", root), "")
	for name, want := range map[string]bool{
		"root.png": false, "reply.png": false, "thumb.png": false, "file.tar.gz": false,
		"shared.png": true, "emoji.png": true,
	} {
		if exists(name) != want {
			t.Fatalf("%s: exists=%v, want %v", name, !want, want)
		}
	}
}

func TestForwardedForOnlyTrustedFromLoopback(t *testing.T) {
	r := newEngine()
	r.GET("/ip", func(c *gin.Context) { c.String(http.StatusOK, c.ClientIP()) })
	for remote, want := range map[string]string{
		"127.0.0.1:1000":   "198.51.100.7",
		"203.0.113.9:1000": "203.0.113.9",
	} {
		req := httptest.NewRequest("GET", "/ip", nil)
		req.RemoteAddr = remote
		req.Header.Set("X-Forwarded-For", "198.51.100.7")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Body.String() != want {
			t.Fatalf("remote %s: got %s, want %s", remote, w.Body.String(), want)
		}
	}
}

func TestEditedMessagesDropUnlinkedMedia(t *testing.T) {
	s, r := groupServer(t)
	s.cfg.MediaDir = t.TempDir()
	general := s.channelID(t, "general")
	for _, name := range []string{"gone.png", "kept.png"} {
		if err := os.WriteFile(filepath.Join(s.cfg.MediaDir, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	var author string
	s.db.QueryRow(`SELECT username FROM users WHERE id = 1`).Scan(&author)
	id := s.send(t, r, author, general, "![a](/api/media/gone.png) ![b](/api/media/kept.png)")
	s.want(t, r, http.StatusOK, author, "PATCH", fmt.Sprintf("/api/messages/%d", id), `{"body":"![b](/api/media/kept.png)"}`)
	for name, want := range map[string]bool{"gone.png": false, "kept.png": true} {
		if _, err := os.Stat(filepath.Join(s.cfg.MediaDir, name)); (err == nil) != want {
			t.Fatalf("%s: err=%v, want exists=%v", name, err, want)
		}
	}
}
