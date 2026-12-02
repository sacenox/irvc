package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
)

func threadTestServer(t *testing.T) (*Server, *gin.Engine) {
	t.Helper()
	t.Setenv("IRVC_TRUSTED_USERS", "")
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	db := OpenDB(filepath.Join(t.TempDir(), "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{cfg: cfg, db: db, hub: newHub(db), previews: newPreviewer(t.TempDir(), false)}
	for i, name := range []string{"ana", "bob"} {
		db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (?, ?, 'x', 0)`, i+1, name)
		db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`, name, i+1, int64(1)<<40)
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	authed := r.Group("/api", s.requireAuth)
	authed.POST("/channels", s.handleCreateChannel)
	authed.GET("/channels/:id/messages", s.handleMessages)
	authed.POST("/channels/:id/messages", s.handleSendMessage)
	authed.GET("/messages/:id/thread", s.handleThread)
	authed.DELETE("/messages/:id", s.handleDeleteMessage)
	return s, r
}

func TestReplyThreadsLifecycleAndValidation(t *testing.T) {
	s, r := threadTestServer(t)
	generalID := s.channelID(t, "general")

	w := s.request(r, "ana", "POST", "/api/channels", `{"type":"text","name":"other"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("create other: %d %s", w.Code, w.Body.String())
	}
	otherID := s.channelID(t, "other")

	w = s.request(r, "ana", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), `{"body":"root question"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("send root: %d %s", w.Code, w.Body.String())
	}
	var root Message
	_ = json.Unmarshal(w.Body.Bytes(), &root)

	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/channels/%d/messages", otherID), fmt.Sprintf(`{"body":"wrong ch","threadRootId":%d}`, root.ID))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("cross-channel thread reply: want 400, got %d", w.Code)
	}

	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), fmt.Sprintf(`{"body":"first reply","threadRootId":%d}`, root.ID))
	if w.Code != http.StatusOK {
		t.Fatalf("send reply 1: %d %s", w.Code, w.Body.String())
	}
	var r1 Message
	_ = json.Unmarshal(w.Body.Bytes(), &r1)
	if r1.ThreadRootID != root.ID {
		t.Fatalf("want threadRootId=%d, got %d", root.ID, r1.ThreadRootID)
	}

	w = s.request(r, "ana", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), fmt.Sprintf(`{"body":"nested","threadRootId":%d}`, r1.ID))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("nested thread reply: want 400, got %d", w.Code)
	}

	w = s.request(r, "ana", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), fmt.Sprintf(`{"body":"second reply","threadRootId":%d}`, root.ID))
	if w.Code != http.StatusOK {
		t.Fatalf("send reply 2: %d %s", w.Code, w.Body.String())
	}

	w = s.request(r, "bob", "GET", fmt.Sprintf("/api/channels/%d/messages", generalID), "")
	if w.Code != http.StatusOK {
		t.Fatalf("list main messages: %d %s", w.Code, w.Body.String())
	}
	var page struct {
		Messages []Message `json:"messages"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &page)
	if len(page.Messages) != 1 {
		t.Fatalf("main list should omit thread replies, got %d messages", len(page.Messages))
	}
	if page.Messages[0].ThreadCount != 2 || len(page.Messages[0].ThreadUsers) != 2 {
		t.Fatalf("unexpected thread summary: %+v", page.Messages[0])
	}

	w = s.request(r, "bob", "GET", fmt.Sprintf("/api/messages/%d/thread", root.ID), "")
	if w.Code != http.StatusOK {
		t.Fatalf("get thread: %d %s", w.Code, w.Body.String())
	}
	var thr struct {
		Root    Message   `json:"root"`
		Replies []Message `json:"replies"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &thr)
	if thr.Root.ID != root.ID || len(thr.Replies) != 2 || thr.Replies[0].Body != "first reply" || thr.Replies[1].Body != "second reply" {
		t.Fatalf("unexpected thread response: %+v", thr)
	}

	w = s.request(r, "bob", "GET", fmt.Sprintf("/api/messages/%d/thread", r1.ID), "")
	if w.Code != http.StatusBadRequest {
		t.Fatalf("open thread on reply: want 400, got %d", w.Code)
	}

	w = s.request(r, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", root.ID), "")
	if w.Code != http.StatusNoContent {
		t.Fatalf("delete root: %d %s", w.Code, w.Body.String())
	}
	var remaining int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM messages WHERE thread_root_id = ?`, root.ID).Scan(&remaining)
	if remaining != 0 {
		t.Fatalf("expected thread replies cascaded on root delete, %d left", remaining)
	}
}
