package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func groupServer(t *testing.T) (*Server, *gin.Engine) {
	s, r := channelServer(t, "")
	s.previews = newPreviewer(t.TempDir(), false)
	for i, name := range []string{"cat", "dan"} {
		s.db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (?, ?, 'x', 0)`, i+3, name)
		s.db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`, name, i+3, int64(1)<<40)
	}
	authed := r.Group("/api", s.requireAuth)
	authed.GET("/channels", s.handleChannels)
	authed.POST("/groups", s.handleCreateGroup)
	authed.POST("/channels/:id/members", s.handleAddMember)
	authed.DELETE("/channels/:id/members", s.handleLeaveGroup)
	authed.GET("/channels/:id/messages", s.handleMessages)
	authed.POST("/channels/:id/messages", s.handleSendMessage)
	authed.POST("/channels/:id/read", s.handleMarkRead)
	authed.GET("/channels/:id/pins", s.handlePins)
	authed.POST("/messages/:id/pin", s.handlePinMessage)
	authed.PATCH("/messages/:id", s.handleEditMessage)
	authed.DELETE("/messages/:id", s.handleDeleteMessage)
	authed.DELETE("/messages/:id/preview", s.handleDeletePreview)
	authed.POST("/messages/:id/reactions", s.handleToggleReaction)
	authed.POST("/channels/:id/voice", s.handleVoiceToken)
	authed.POST("/channels/:id/ring", s.handleRing(true))
	return s, r
}

func (s *Server) want(t *testing.T, r *gin.Engine, code int, username, method, path, body string) []byte {
	t.Helper()
	w := s.request(r, username, method, path, body)
	if w.Code != code {
		t.Fatalf("%s %s %s: got %d, want %d: %s", username, method, path, w.Code, code, w.Body)
	}
	return w.Body.Bytes()
}

func (s *Server) newGroup(t *testing.T, r *gin.Engine, username, userIDs string) Channel {
	t.Helper()
	var ch Channel
	if err := json.Unmarshal(s.want(t, r, 200, username, "POST", "/api/groups", `{"userIds":[`+userIDs+`]}`), &ch); err != nil {
		t.Fatal(err)
	}
	return ch
}

func (s *Server) listed(t *testing.T, r *gin.Engine, username string, id int64) *Channel {
	t.Helper()
	var channels []Channel
	if err := json.Unmarshal(s.want(t, r, 200, username, "GET", "/api/channels", ""), &channels); err != nil {
		t.Fatal(err)
	}
	for _, ch := range channels {
		if ch.ID == id {
			return &ch
		}
	}
	return nil
}

func (s *Server) send(t *testing.T, r *gin.Engine, username string, channelID int64, body string) int64 {
	t.Helper()
	var m Message
	path := fmt.Sprintf("/api/channels/%d/messages", channelID)
	if err := json.Unmarshal(s.want(t, r, 200, username, "POST", path, `{"body":"`+body+`"}`), &m); err != nil {
		t.Fatal(err)
	}
	return m.ID
}

func TestGroupCreate(t *testing.T) {
	s, r := groupServer(t)
	s.want(t, r, 400, "ana", "POST", "/api/groups", `{"userIds":[2]}`)
	s.want(t, r, 400, "ana", "POST", "/api/groups", `{"userIds":[1,2,2]}`)
	s.want(t, r, 404, "ana", "POST", "/api/groups", `{"userIds":[2,99]}`)

	first := s.newGroup(t, r, "ana", "2,3")
	second := s.newGroup(t, r, "ana", "2,3")
	if first.ID == second.ID {
		t.Fatal("two chats with the same members must both exist")
	}
	if first.Name != "bob, cat" || fmt.Sprint(first.Members) != "[1 2 3]" {
		t.Fatalf("creator sees %+v", first)
	}
	for _, ch := range []Channel{first, second} {
		if got := s.listed(t, r, "bob", ch.ID); got == nil || got.Name != "ana, cat" || got.Type != "group" {
			t.Fatalf("bob sees %+v", got)
		}
		if s.listed(t, r, "dan", ch.ID) != nil {
			t.Fatal("a non-member must not see the chat")
		}
	}
}

func TestGroupRefusesNonMember(t *testing.T) {
	s, r := groupServer(t)
	s.cfg.LiveKitKey, s.cfg.LiveKitSecret, s.cfg.LiveKitURL = "k", "s", "ws://x"
	ch := s.newGroup(t, r, "ana", "2,3")
	msg := s.send(t, r, "ana", ch.ID, "hello")
	channel := fmt.Sprintf("/api/channels/%d", ch.ID)
	message := fmt.Sprintf("/api/messages/%d", msg)

	for _, req := range []struct{ method, path, body string }{
		{"GET", channel + "/messages", ""},
		{"POST", channel + "/messages", `{"body":"hi"}`},
		{"POST", channel + "/read", ""},
		{"GET", channel + "/pins", ""},
		{"POST", message + "/pin", ""},
		{"POST", message + "/reactions", `{"reaction":"❤️"}`},
		{"POST", channel + "/voice", ""},
		{"POST", channel + "/ring", ""},
		{"POST", channel + "/members", `{"userId":4}`},
		{"DELETE", channel + "/members", ""},
	} {
		s.want(t, r, 403, "dan", req.method, req.path, req.body)
	}
	s.want(t, r, 400, "ana", "POST", channel+"/voice", "")
	s.want(t, r, 400, "ana", "POST", channel+"/ring", "")
	s.want(t, r, 400, "ana", "DELETE", channel, "")
	s.want(t, r, 400, "dan", "DELETE", channel, "")
	s.want(t, r, 200, "bob", "GET", channel+"/messages", "")
	s.want(t, r, 200, "bob", "POST", message+"/pin", "")
}

func TestGroupEventsReachOnlyMembers(t *testing.T) {
	s, r := groupServer(t)
	ana, bob, cat, dan := testClient(s.hub, 1, "ana"), testClient(s.hub, 2, "bob"), testClient(s.hub, 3, "cat"), testClient(s.hub, 4, "dan")
	ch := s.newGroup(t, r, "ana", "2,3")
	if ev := string(<-bob.send); !strings.Contains(ev, `"type":"channel"`) || !strings.Contains(ev, `"name":"ana, cat"`) {
		t.Fatalf("bob got %s", ev)
	}
	drain(ana, bob, cat, dan)

	msg := s.send(t, r, "ana", ch.ID, "hello")
	message := fmt.Sprintf("/api/messages/%d", msg)
	s.want(t, r, 200, "ana", "PATCH", message, `{"body":"edited"}`)
	s.want(t, r, 200, "bob", "POST", message+"/reactions", `{"reaction":"❤️"}`)
	s.want(t, r, 200, "bob", "POST", message+"/pin", "")
	s.want(t, r, 200, "ana", "DELETE", message+"/preview", "")
	s.hub.typing(cat, ch.ID)
	s.hub.typing(dan, ch.ID)
	s.want(t, r, 204, "ana", "DELETE", message, "")
	if len(ana.send) != 8 || len(bob.send) != 7 || len(cat.send) != 7 {
		t.Fatalf("members got %d, %d, %d events, want 8 with the author's read_state, 7 and 7", len(ana.send), len(bob.send), len(cat.send))
	}
	if got(dan) {
		t.Fatalf("a non-member got %s", <-dan.send)
	}
}

func TestGroupAddMember(t *testing.T) {
	s, r := groupServer(t)
	ch := s.newGroup(t, r, "ana", "2,3")
	s.send(t, r, "ana", ch.ID, "before dan")
	members := fmt.Sprintf("/api/channels/%d/members", ch.ID)
	s.want(t, r, 404, "bob", "POST", members, `{"userId":99}`)
	s.want(t, r, 409, "bob", "POST", members, `{"userId":3}`)

	ana, dan := testClient(s.hub, 1, "ana"), testClient(s.hub, 4, "dan")
	s.want(t, r, 204, "bob", "POST", members, `{"userId":4}`)
	if ev := string(<-ana.send); !strings.Contains(ev, `"name":"bob, cat, dan"`) {
		t.Fatalf("ana got %s", ev)
	}
	if ev := string(<-dan.send); !strings.Contains(ev, `"name":"ana, bob, cat"`) {
		t.Fatalf("dan got %s", ev)
	}
	if got := s.listed(t, r, "dan", ch.ID); got == nil || got.unreadCount() != 0 {
		t.Fatalf("history must start as read for a new member: %+v", got)
	}
	if got := s.listed(t, r, "bob", ch.ID); got == nil || got.unreadCount() != 1 {
		t.Fatalf("bob has not read it: %+v", got)
	}
	body := s.want(t, r, 200, "dan", "GET", fmt.Sprintf("/api/channels/%d/messages", ch.ID), "")
	if !strings.Contains(string(body), "before dan") {
		t.Fatalf("a new member must see the whole history: %s", body)
	}
	s.send(t, r, "ana", ch.ID, "after dan")
	if got := s.listed(t, r, "dan", ch.ID); got.unreadCount() != 1 {
		t.Fatalf("dan unread = %d, want 1", got.unreadCount())
	}
}

func TestGroupLeave(t *testing.T) {
	s, r := groupServer(t)
	ch := s.newGroup(t, r, "ana", "2,3")
	kept := s.send(t, r, "ana", ch.ID, "kept")
	gone := s.send(t, r, "ana", ch.ID, "gone")
	s.send(t, r, "bob", ch.ID, "unread by ana")
	members := fmt.Sprintf("/api/channels/%d/members", ch.ID)

	ana, bob := testClient(s.hub, 1, "ana"), testClient(s.hub, 2, "bob")
	s.want(t, r, 204, "ana", "DELETE", members, "")
	if ev := string(<-ana.send); !strings.Contains(ev, `"type":"channel_delete"`) {
		t.Fatalf("ana got %s", ev)
	}
	if ev := string(<-bob.send); !strings.Contains(ev, `"name":"cat"`) {
		t.Fatalf("bob got %s", ev)
	}
	if s.listed(t, r, "ana", ch.ID) != nil {
		t.Fatal("the chat must disappear for a member who left")
	}
	s.want(t, r, 403, "ana", "PATCH", fmt.Sprintf("/api/messages/%d", kept), `{"body":"changed"}`)
	s.want(t, r, 403, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", gone), "")
	s.want(t, r, 403, "ana", "DELETE", fmt.Sprintf("/api/messages/%d/preview", kept), "")
	s.want(t, r, 403, "ana", "DELETE", members, "")
	var n int
	s.db.QueryRow(`SELECT COUNT(*) FROM messages WHERE channel_id = ? AND body IN ('kept', 'gone')`, ch.ID).Scan(&n)
	if n != 2 {
		t.Fatalf("%d of ana's messages survive unchanged, want 2", n)
	}
	s.db.QueryRow(`SELECT COUNT(*) FROM read_state WHERE channel_id = ? AND user_id = 1`, ch.ID).Scan(&n)
	if n != 0 {
		t.Fatal("leaving must drop the read state")
	}

	s.want(t, r, 204, "bob", "DELETE", members, "")
	if got := s.listed(t, r, "cat", ch.ID); got == nil || got.Name != "cat" {
		t.Fatalf("the last member sees %+v", got)
	}
	s.want(t, r, 204, "cat", "DELETE", members, "")
	for _, table := range []string{"channels WHERE id", "messages WHERE channel_id", "members WHERE channel_id", "read_state WHERE channel_id"} {
		s.db.QueryRow(`SELECT COUNT(*) FROM `+table+` = ?`, ch.ID).Scan(&n)
		if n != 0 {
			t.Fatalf("%d rows left in %s after the last member left", n, table)
		}
	}
}

func TestDMStaysPrivate(t *testing.T) {
	s, r := groupServer(t)
	authed := r.Group("/api", s.requireAuth)
	authed.POST("/dms/:userId", s.handleOpenDM)
	var dm Channel
	json.Unmarshal(s.want(t, r, 200, "ana", "POST", "/api/dms/2", ""), &dm)
	msg := s.send(t, r, "ana", dm.ID, "hello")
	channel := fmt.Sprintf("/api/channels/%d", dm.ID)
	if got := s.listed(t, r, "bob", dm.ID); got == nil || got.Name != "ana" || got.unreadCount() != 1 {
		t.Fatalf("bob sees %+v", got)
	}
	if s.listed(t, r, "cat", dm.ID) != nil {
		t.Fatal("a DM must be listed only for its two participants")
	}
	s.want(t, r, 403, "cat", "GET", channel+"/messages", "")
	s.want(t, r, 403, "cat", "POST", fmt.Sprintf("/api/messages/%d/pin", msg), "")
	s.want(t, r, 403, "cat", "POST", channel+"/ring", "")
	s.want(t, r, 204, "bob", "POST", channel+"/ring", "")
	s.want(t, r, 400, "bob", "DELETE", channel+"/members", "")
	s.want(t, r, http.StatusServiceUnavailable, "bob", "POST", channel+"/voice", "")
	s.want(t, r, 403, "cat", "POST", channel+"/voice", "")
}
