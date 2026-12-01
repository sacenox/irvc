package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func channelServer(t *testing.T, trustedUsers string) (*Server, *gin.Engine) {
	t.Setenv("IRVC_TRUSTED_USERS", trustedUsers)
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	db := OpenDB(filepath.Join(t.TempDir(), "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{cfg: cfg, db: db, hub: newHub(db)}
	for i, name := range []string{"ana", "bob"} {
		db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (?, ?, 'x', 0)`, i+1, name)
		db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`, name, i+1, int64(1)<<40)
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	authed := r.Group("/api", s.requireAuth)
	authed.GET("/me", s.handleMe)
	authed.POST("/channels", s.requireTrusted, s.handleCreateChannel)
	authed.DELETE("/channels/:id", s.requireTrusted, s.handleDeleteChannel)
	return s, r
}

func (s *Server) request(r *gin.Engine, username, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign(username)})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func (s *Server) channelID(t *testing.T, name string) int64 {
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM channels WHERE name = ?`, name).Scan(&id); err != nil {
		t.Fatalf("channel %q: %v", name, err)
	}
	return id
}

func TestTrustedUsersUnset(t *testing.T) {
	s, r := channelServer(t, "")
	for _, name := range []string{"ana", "bob"} {
		if w := s.request(r, name, "GET", "/api/me", ""); !strings.Contains(w.Body.String(), `"trusted":true`) {
			t.Fatalf("%s /me: %s", name, w.Body)
		}
		if w := s.request(r, name, "POST", "/api/channels", `{"type":"text","name":"by-`+name+`"}`); w.Code != http.StatusOK {
			t.Fatalf("%s create: %d %s", name, w.Code, w.Body)
		}
		path := fmt.Sprintf("/api/channels/%d", s.channelID(t, "by-"+name))
		if w := s.request(r, name, "DELETE", path, ""); w.Code != http.StatusNoContent {
			t.Fatalf("%s delete: %d %s", name, w.Code, w.Body)
		}
	}
}

func TestTrustedUsersSet(t *testing.T) {
	s, r := channelServer(t, " ana , carl")

	if w := s.request(r, "ana", "GET", "/api/me", ""); !strings.Contains(w.Body.String(), `"trusted":true`) {
		t.Fatalf("ana /me: %s", w.Body)
	}
	if w := s.request(r, "bob", "GET", "/api/me", ""); !strings.Contains(w.Body.String(), `"trusted":false`) {
		t.Fatalf("bob /me: %s", w.Body)
	}

	for _, kind := range []string{"text", "voice"} {
		body := `{"type":"` + kind + `","name":"room"}`
		if w := s.request(r, "bob", "POST", "/api/channels", body); w.Code != http.StatusForbidden {
			t.Fatalf("bob create %s: %d %s", kind, w.Code, w.Body)
		}
		if w := s.request(r, "ana", "POST", "/api/channels", body); w.Code != http.StatusOK {
			t.Fatalf("ana create %s: %d %s", kind, w.Code, w.Body)
		}
		var id int64
		if err := s.db.QueryRow(`SELECT id FROM channels WHERE name = 'room' AND type = ?`, kind).Scan(&id); err != nil {
			t.Fatal(err)
		}
		path := fmt.Sprintf("/api/channels/%d", id)
		if w := s.request(r, "bob", "DELETE", path, ""); w.Code != http.StatusForbidden {
			t.Fatalf("bob delete %s: %d %s", kind, w.Code, w.Body)
		}
		if w := s.request(r, "ana", "DELETE", path, ""); w.Code != http.StatusNoContent {
			t.Fatalf("ana delete %s: %d %s", kind, w.Code, w.Body)
		}
	}
}

func TestTrustedUsersMatchExactly(t *testing.T) {
	s, r := channelServer(t, "Ana,bobby")
	for _, name := range []string{"ana", "bob"} {
		if w := s.request(r, name, "POST", "/api/channels", `{"type":"text","name":"room"}`); w.Code != http.StatusForbidden {
			t.Fatalf("%s create: %d %s", name, w.Code, w.Body)
		}
	}
}
