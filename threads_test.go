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

type threadsPageResp struct {
	Threads []ThreadItem `json:"threads"`
	HasMore bool         `json:"hasMore"`
}

func threadsListServer(t *testing.T) (*Server, *gin.Engine, int64) {
	s, r := groupServer(t)
	authed := r.Group("/api", s.requireAuth)
	authed.GET("/threads", s.handleThreads)
	authed.GET("/channels/:id/threads", s.handleChannelThreads)
	authed.POST("/dms/:userId", s.handleOpenDM)
	return s, r, s.channelID(t, "general")
}

func (s *Server) listThreads(t *testing.T, r *gin.Engine, username, path string) threadsPageResp {
	t.Helper()
	var resp threadsPageResp
	if err := json.Unmarshal(s.want(t, r, 200, username, "GET", path, ""), &resp); err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestListThreadsOrderingFilteringAndLifecycle(t *testing.T) {
	s, r, general := threadsListServer(t)
	s.db.Exec(`INSERT INTO channels (id, type, name, position, created_at) VALUES (20, 'text', 'dev', 2, 0)`)

	noReplies := s.send(t, r, "ana", general, "just a normal message")
	root1 := s.send(t, r, "ana", general, "first thread root")
	r1a := s.sendThreadReply(t, r, "bob", general, root1, "reply 1a")

	root2 := s.send(t, r, "cat", 20, "dev thread root")
	r2a := s.sendThreadReply(t, r, "ana", 20, root2, "dev reply 1")

	all := s.listThreads(t, r, "ana", "/api/threads")
	if len(all.Threads) != 2 || all.HasMore {
		t.Fatalf("want 2 threads, got %d (hasMore=%v)", len(all.Threads), all.HasMore)
	}
	if all.Threads[0].Message.ID != root2 || all.Threads[0].LastReplyID != r2a || all.Threads[0].Channel.Name != "dev" {
		t.Fatalf("expected dev thread first, got %+v", all.Threads[0])
	}
	if all.Threads[1].Message.ID != root1 || all.Threads[1].LastReplyID != r1a || all.Threads[1].Channel.Name != "general" {
		t.Fatalf("expected general thread second, got %+v", all.Threads[1])
	}
	for _, item := range all.Threads {
		if item.Message.ID == noReplies {
			t.Fatalf("message without replies should not appear in threads")
		}
	}

	r1b := s.sendThreadReply(t, r, "cat", general, root1, "bumping first thread")
	all = s.listThreads(t, r, "ana", "/api/threads")
	if len(all.Threads) != 2 || all.Threads[0].Message.ID != root1 || all.Threads[0].LastReplyID != r1b {
		t.Fatalf("expected bumped root1 first, got %+v", all.Threads)
	}
	if all.Threads[0].Message.ThreadCount != 2 || len(all.Threads[0].Message.ThreadUsers) != 2 {
		t.Fatalf("unexpected thread summary on root1: %+v", all.Threads[0].Message)
	}

	byQuery := s.listThreads(t, r, "ana", fmt.Sprintf("/api/threads?channel=%d", 20))
	byPath := s.listThreads(t, r, "ana", "/api/channels/20/threads")
	if len(byQuery.Threads) != 1 || byQuery.Threads[0].Message.ID != root2 {
		t.Fatalf("query filter mismatch: %+v", byQuery.Threads)
	}
	if len(byPath.Threads) != 1 || byPath.Threads[0].Message.ID != root2 {
		t.Fatalf("channel path mismatch: %+v", byPath.Threads)
	}

	s.want(t, r, http.StatusNoContent, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", r2a), "")
	afterDeleteReply := s.listThreads(t, r, "ana", "/api/threads")
	if len(afterDeleteReply.Threads) != 1 || afterDeleteReply.Threads[0].Message.ID != root1 {
		t.Fatalf("deleting last reply should remove thread from list, got %+v", afterDeleteReply.Threads)
	}

	s.want(t, r, http.StatusNoContent, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", root1), "")
	afterDeleteRoot := s.listThreads(t, r, "ana", "/api/threads")
	if len(afterDeleteRoot.Threads) != 0 {
		t.Fatalf("deleting root should leave 0 threads, got %+v", afterDeleteRoot.Threads)
	}
}

func TestListThreadsAccessControl(t *testing.T) {
	s, r, general := threadsListServer(t)
	var voiceCh int64
	_ = s.db.QueryRow(`SELECT id FROM channels WHERE type = 'voice' AND name = 'general'`).Scan(&voiceCh)

	var dm Channel
	_ = json.Unmarshal(s.want(t, r, 200, "ana", "POST", "/api/dms/2", ""), &dm)
	var group Channel
	_ = json.Unmarshal(s.want(t, r, 200, "ana", "POST", "/api/groups", `{"userIds":[2,3]}`), &group)

	pubRoot := s.send(t, r, "ana", general, "public thread")
	s.sendThreadReply(t, r, "bob", general, pubRoot, "public reply")

	dmRoot := s.send(t, r, "ana", dm.ID, "secret dm thread")
	s.sendThreadReply(t, r, "bob", dm.ID, dmRoot, "secret dm reply")

	grpRoot := s.send(t, r, "ana", group.ID, "group thread")
	s.sendThreadReply(t, r, "cat", group.ID, grpRoot, "group reply")

	danThreads := s.listThreads(t, r, "dan", "/api/threads")
	if len(danThreads.Threads) != 1 || danThreads.Threads[0].Message.ID != pubRoot {
		t.Fatalf("dan should only see public thread, got %+v", danThreads.Threads)
	}

	catThreads := s.listThreads(t, r, "cat", "/api/threads")
	if len(catThreads.Threads) != 2 {
		t.Fatalf("cat should see public + group threads, got %+v", catThreads.Threads)
	}
	for _, item := range catThreads.Threads {
		if item.Message.ID == dmRoot {
			t.Fatalf("cat leaked ana/bob DM thread: %+v", item)
		}
	}

	anaThreads := s.listThreads(t, r, "ana", "/api/threads")
	if len(anaThreads.Threads) != 3 {
		t.Fatalf("ana should see all 3 threads, got %+v", anaThreads.Threads)
	}
	for _, item := range anaThreads.Threads {
		if item.Message.ID == dmRoot && item.Channel.Name != "bob" {
			t.Fatalf("expected DM channel display name 'bob' for ana, got %+v", item.Channel)
		}
	}

	s.want(t, r, 403, "dan", "GET", fmt.Sprintf("/api/channels/%d/threads", dm.ID), "")
	s.want(t, r, 403, "dan", "GET", fmt.Sprintf("/api/channels/%d/threads", group.ID), "")
	s.want(t, r, 403, "dan", "GET", fmt.Sprintf("/api/threads?channel=%d", dm.ID), "")
	s.want(t, r, 403, "dan", "GET", fmt.Sprintf("/api/threads?channel=%d", group.ID), "")
	s.want(t, r, 400, "ana", "GET", fmt.Sprintf("/api/channels/%d/threads", voiceCh), "")
	s.want(t, r, 400, "ana", "GET", fmt.Sprintf("/api/threads?channel=%d", voiceCh), "")
	s.want(t, r, 400, "ana", "GET", "/api/channels/nope/threads", "")
	s.want(t, r, 404, "ana", "GET", "/api/channels/999999/threads", "")
}

func TestListThreadsPagination(t *testing.T) {
	s, r, general := threadsListServer(t)
	total := threadsPage + 5
	roots := make([]int64, 0, total)
	for i := range total {
		rootID := s.send(t, r, "ana", general, fmt.Sprintf("root %d", i))
		s.sendThreadReply(t, r, "bob", general, rootID, fmt.Sprintf("reply %d", i))
		roots = append(roots, rootID)
	}

	p1 := s.listThreads(t, r, "ana", "/api/threads")
	if len(p1.Threads) != threadsPage || !p1.HasMore {
		t.Fatalf("page 1: got %d threads hasMore=%v", len(p1.Threads), p1.HasMore)
	}
	if p1.Threads[0].Message.ID != roots[total-1] {
		t.Fatalf("page 1 first should be newest root %d, got %d", roots[total-1], p1.Threads[0].Message.ID)
	}

	cursor := p1.Threads[len(p1.Threads)-1].LastReplyID
	p2 := s.listThreads(t, r, "ana", fmt.Sprintf("/api/threads?before=%d", cursor))
	if len(p2.Threads) != 5 || p2.HasMore {
		t.Fatalf("page 2: got %d threads hasMore=%v", len(p2.Threads), p2.HasMore)
	}
	if p2.Threads[len(p2.Threads)-1].Message.ID != roots[0] {
		t.Fatalf("page 2 last should be oldest root %d, got %d", roots[0], p2.Threads[len(p2.Threads)-1].Message.ID)
	}

	seen := map[int64]bool{}
	for _, item := range append(p1.Threads, p2.Threads...) {
		if seen[item.Message.ID] {
			t.Fatalf("duplicate thread %d across pages", item.Message.ID)
		}
		seen[item.Message.ID] = true
	}
	if len(seen) != total {
		t.Fatalf("expected %d unique threads across pages, got %d", total, len(seen))
	}
}

func TestThreadsMigrationIndexOnLegacyDB(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	db := OpenDB(path)
	if _, err := db.Exec(`DROP INDEX IF EXISTS idx_messages_replies`); err != nil {
		t.Fatal(err)
	}
	db.Close()

	db = OpenDB(path)
	defer db.Close()
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_messages_replies'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("expected idx_messages_replies to be recreated on legacy DB, got %d", count)
	}
}
