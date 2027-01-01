package main

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/gin-gonic/gin"
)

type mentionList struct {
	Mentions []Mention      `json:"mentions"`
	HasMore  bool           `json:"hasMore"`
	Unread   []mentionCount `json:"unread"`
}

func mentionServer(t *testing.T) (*Server, *gin.Engine, int64) {
	s, r := groupServer(t)
	r.Group("/api", s.requireAuth).GET("/mentions", s.handleMentions)
	return s, r, s.channelID(t, "general")
}

func (s *Server) mentions(t *testing.T, r *gin.Engine, username, query string) mentionList {
	t.Helper()
	var list mentionList
	if err := json.Unmarshal(s.want(t, r, 200, username, "GET", "/api/mentions"+query, ""), &list); err != nil {
		t.Fatal(err)
	}
	return list
}

func (s *Server) wantKinds(t *testing.T, r *gin.Engine, want map[string]string) {
	t.Helper()
	for _, name := range []string{"ana", "bob", "cat", "dan"} {
		got := ""
		for _, n := range s.mentions(t, r, name, "").Mentions {
			got += n.Kind
		}
		if got != want[name] {
			t.Fatalf("%s has mentions %q, want %q", name, got, want[name])
		}
	}
}

func (s *Server) setOnline(userID int64) {
	s.hub.clients[userID] = map[*client]bool{{}: true}
}

func TestMentionDirect(t *testing.T) {
	s, r, general := mentionServer(t)
	id := s.send(t, r, "ana", general, "hi @BOB, and @ana")
	s.wantKinds(t, r, map[string]string{"bob": "direct"})
	n := s.mentions(t, r, "bob", "").Mentions[0]
	if n.Message.ID != id || n.Message.Username != "ana" || n.Channel.ID != general || n.Channel.Name != "general" || !n.Unread {
		t.Fatalf("bob sees %+v", n)
	}
}

func TestMentionWholeWord(t *testing.T) {
	s, r, general := mentionServer(t)
	s.send(t, r, "ana", general, "@bob-smith x@bob @bobby mail@bob.com")
	s.wantKinds(t, r, nil)
}

func TestMentionEveryone(t *testing.T) {
	s, r, general := mentionServer(t)
	s.send(t, r, "ana", general, "@everyone hi")
	s.wantKinds(t, r, map[string]string{"bob": "everyone", "cat": "everyone", "dan": "everyone"})
}

func TestMentionHere(t *testing.T) {
	s, r, general := mentionServer(t)
	s.setOnline(1)
	s.setOnline(3)
	s.send(t, r, "ana", general, "@here hi")
	s.wantKinds(t, r, map[string]string{"cat": "here"})
}

func TestMentionMostSpecific(t *testing.T) {
	s, r, general := mentionServer(t)
	s.setOnline(2)
	s.setOnline(3)
	s.send(t, r, "ana", general, "@bob @everyone @here")
	s.wantKinds(t, r, map[string]string{"bob": "direct", "cat": "everyone", "dan": "everyone"})
}

func TestMentionReservedNames(t *testing.T) {
	s, r, general := mentionServer(t)
	s.db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (5, 'here', 'x', 0)`)
	s.db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('here', 5, ?)`, int64(1)<<40)
	s.send(t, r, "ana", general, "@here hi")
	if got := s.mentions(t, r, "here", "").Mentions; len(got) != 0 {
		t.Fatalf("an offline user named here got %+v", got)
	}
}

func TestMentionGroupMembersOnly(t *testing.T) {
	s, r, _ := mentionServer(t)
	ch := s.newGroup(t, r, "ana", "2,3")
	s.send(t, r, "ana", ch.ID, "@everyone @dan")
	s.wantKinds(t, r, map[string]string{"bob": "everyone", "cat": "everyone"})
	if n := s.mentions(t, r, "bob", "").Mentions[0]; n.Channel.Type != "group" || n.Channel.Name != "ana, cat" {
		t.Fatalf("bob sees channel %+v", n.Channel)
	}
	s.want(t, r, 204, "bob", "DELETE", fmt.Sprintf("/api/channels/%d/members", ch.ID), "")
	s.wantKinds(t, r, map[string]string{"cat": "everyone"})
}

func TestMentionAction(t *testing.T) {
	s, r, general := mentionServer(t)
	s.send(t, r, "ana", general, "/me waves at @bob and @everyone")
	s.wantKinds(t, r, nil)
}

func TestMentionEdit(t *testing.T) {
	s, r, general := mentionServer(t)
	path := fmt.Sprintf("/api/messages/%d", s.send(t, r, "ana", general, "@bob hi"))
	s.wantKinds(t, r, map[string]string{"bob": "direct"})
	s.want(t, r, 200, "ana", "PATCH", path, `{"body":"hi @cat"}`)
	s.wantKinds(t, r, map[string]string{"cat": "direct"})
	s.want(t, r, 200, "ana", "PATCH", path, `{"body":"hi"}`)
	s.wantKinds(t, r, nil)
}

func TestMentionDelete(t *testing.T) {
	s, r, general := mentionServer(t)
	id := s.send(t, r, "ana", general, "@bob @everyone")
	s.want(t, r, 204, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", id), "")
	s.wantKinds(t, r, nil)

	s.db.Exec(`INSERT INTO channels (id, type, name, position, created_at) VALUES (50, 'text', 'temp', 9, 0)`)
	s.send(t, r, "ana", 50, "@everyone")
	s.want(t, r, 204, "ana", "DELETE", "/api/channels/50", "")
	s.wantKinds(t, r, nil)
}

func TestMentionRead(t *testing.T) {
	s, r, general := mentionServer(t)
	s.send(t, r, "ana", general, "@bob hi")
	list := s.mentions(t, r, "bob", "")
	if !list.Mentions[0].Unread || fmt.Sprint(list.Unread) != fmt.Sprintf("[{%d 0 direct 1}]", general) {
		t.Fatalf("before reading: %+v", list)
	}
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")
	list = s.mentions(t, r, "bob", "")
	if list.Mentions[0].Unread || len(list.Unread) != 0 {
		t.Fatalf("after reading: %+v", list)
	}
}

func TestMentionPages(t *testing.T) {
	s, r, general := mentionServer(t)
	first := s.send(t, r, "ana", general, "@bob oldest")
	for i := 0; i < 249; i++ {
		s.send(t, r, "ana", general, "filler")
	}
	if list := s.mentions(t, r, "bob", ""); len(list.Mentions) != 1 || list.Mentions[0].Message.ID != first || list.HasMore {
		t.Fatalf("one old mention: %+v", list)
	}
	for i := 0; i < 120; i++ {
		s.send(t, r, "ana", general, "@bob again")
	}
	list := s.mentions(t, r, "bob", "")
	if len(list.Mentions) != 100 || !list.HasMore || list.Mentions[0].Message.ID < list.Mentions[99].Message.ID {
		t.Fatalf("first page: %d mentions, hasMore %v", len(list.Mentions), list.HasMore)
	}
	older := s.mentions(t, r, "bob", fmt.Sprintf("?before=%d", list.Mentions[99].Message.ID))
	if len(older.Mentions) != 21 || older.HasMore || older.Mentions[20].Message.ID != first {
		t.Fatalf("second page: %d mentions, hasMore %v", len(older.Mentions), older.HasMore)
	}
}
