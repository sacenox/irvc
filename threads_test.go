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

func TestRepliesInsideThreadsAndScopeValidation(t *testing.T) {
	s, r := threadTestServer(t)
	generalID := s.channelID(t, "general")

	w := s.request(r, "ana", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), `{"body":"first top-level"}`)
	var top1 Message
	_ = json.Unmarshal(w.Body.Bytes(), &top1)

	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), fmt.Sprintf(`{"body":"inline reply to top1","replyToId":%d}`, top1.ID))
	var top2 Message
	_ = json.Unmarshal(w.Body.Bytes(), &top2)

	w = s.request(r, "ana", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), fmt.Sprintf(`{"body":"thread msg 1","threadRootId":%d}`, top2.ID))
	if w.Code != http.StatusOK {
		t.Fatalf("thread msg 1: %d %s", w.Code, w.Body.String())
	}
	var tr1 Message
	_ = json.Unmarshal(w.Body.Bytes(), &tr1)

	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), fmt.Sprintf(`{"body":"quote inside thread","threadRootId":%d,"replyToId":%d}`, top2.ID, tr1.ID))
	if w.Code != http.StatusOK {
		t.Fatalf("quote inside thread: %d %s", w.Code, w.Body.String())
	}
	var tr2 Message
	_ = json.Unmarshal(w.Body.Bytes(), &tr2)
	if tr2.ReplyTo == nil || tr2.ReplyTo.ID != tr1.ID || tr2.ReplyTo.Body != "thread msg 1" {
		t.Fatalf("unexpected thread replyTo: %+v", tr2)
	}

	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), fmt.Sprintf(`{"body":"bad main->thread","replyToId":%d}`, tr1.ID))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("main replying to thread msg: want 400, got %d", w.Code)
	}

	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), fmt.Sprintf(`{"body":"bad thread->other top","threadRootId":%d,"replyToId":%d}`, top2.ID, top1.ID))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("thread replying to unrelated top-level msg: want 400, got %d", w.Code)
	}

	w = s.request(r, "ana", "GET", fmt.Sprintf("/api/messages/%d/thread", top2.ID), "")
	if w.Code != http.StatusOK {
		t.Fatalf("get thread: %d %s", w.Code, w.Body.String())
	}
	var thr struct {
		Root    Message   `json:"root"`
		Replies []Message `json:"replies"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &thr)
	if thr.Root.ReplyTo == nil || thr.Root.ReplyTo.ID != top1.ID {
		t.Fatalf("root lost replyTo in thread view: %+v", thr.Root)
	}
	if len(thr.Replies) != 2 || thr.Replies[1].ReplyTo == nil || thr.Replies[1].ReplyTo.ID != tr1.ID {
		t.Fatalf("thread replies missing inline replyTo: %+v", thr.Replies)
	}
}
