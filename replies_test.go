package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
)

func replyTestServer(t *testing.T) (*Server, *gin.Engine) {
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
	authed.PATCH("/messages/:id", s.handleEditMessage)
	authed.DELETE("/messages/:id", s.handleDeleteMessage)
	authed.POST("/messages/:id/reactions", s.handleToggleReaction)
	return s, r
}

func TestMessageRepliesFlowAndValidation(t *testing.T) {
	s, r := replyTestServer(t)
	generalID := s.channelID(t, "general")

	w := s.request(r, "ana", "POST", "/api/channels", `{"type":"text","name":"other"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("create other channel: %d %s", w.Code, w.Body.String())
	}
	otherID := s.channelID(t, "other")

	w = s.request(r, "ana", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), `{"body":"first line\nsecond line"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("send original: %d %s", w.Code, w.Body.String())
	}
	var orig Message
	if err := json.Unmarshal(w.Body.Bytes(), &orig); err != nil {
		t.Fatal(err)
	}

	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/channels/%d/messages", otherID), fmt.Sprintf(`{"body":"cross channel","replyToId":%d}`, orig.ID))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("cross-channel reply: want 400, got %d %s", w.Code, w.Body.String())
	}

	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), fmt.Sprintf(`{"body":"got it","replyToId":%d}`, orig.ID))
	if w.Code != http.StatusOK {
		t.Fatalf("send reply: %d %s", w.Code, w.Body.String())
	}
	var rep Message
	if err := json.Unmarshal(w.Body.Bytes(), &rep); err != nil {
		t.Fatal(err)
	}
	if rep.ReplyToID != orig.ID || rep.ReplyTo == nil || rep.ReplyTo.Username != "ana" || rep.ReplyTo.Body != "first line second line" {
		t.Fatalf("unexpected reply payload: %+v", rep)
	}

	w = s.request(r, "bob", "PATCH", fmt.Sprintf("/api/messages/%d", rep.ID), `{"body":"got it updated"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("edit reply: %d %s", w.Code, w.Body.String())
	}
	var edited Message
	_ = json.Unmarshal(w.Body.Bytes(), &edited)
	if edited.ReplyTo == nil || edited.ReplyTo.ID != orig.ID {
		t.Fatalf("edit dropped replyTo: %+v", edited)
	}

	w = s.request(r, "ana", "POST", fmt.Sprintf("/api/messages/%d/reactions", rep.ID), `{"reaction":"+1"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("react reply: %d %s", w.Code, w.Body.String())
	}
	var reacted Message
	_ = json.Unmarshal(w.Body.Bytes(), &reacted)
	if reacted.ReplyTo == nil || reacted.ReplyTo.ID != orig.ID {
		t.Fatalf("reaction dropped replyTo: %+v", reacted)
	}

	w = s.request(r, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", orig.ID), "")
	if w.Code != http.StatusNoContent {
		t.Fatalf("delete original: %d %s", w.Code, w.Body.String())
	}

	w = s.request(r, "bob", "GET", fmt.Sprintf("/api/channels/%d/messages", generalID), "")
	if w.Code != http.StatusOK {
		t.Fatalf("list messages: %d %s", w.Code, w.Body.String())
	}
	var page struct {
		Messages []Message `json:"messages"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &page)
	if len(page.Messages) != 1 || page.Messages[0].ReplyTo == nil || !page.Messages[0].ReplyTo.Deleted {
		t.Fatalf("expected deleted reply marker, got %+v", page.Messages)
	}
}
