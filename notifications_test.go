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
	"github.com/gorilla/websocket"
)

func notificationServer(t *testing.T) (*Server, *gin.Engine, int64) {
	t.Helper()
	s, r, general := prefsServer(t)
	r.POST("/api/claim", s.handleClaim)
	authed := r.Group("/api", s.requireAuth)
	authed.POST("/dms/:userId", s.handleOpenDM)
	authed.PATCH("/channels/:id/topic", s.handleSetTopic)
	authed.POST("/messages/:id/thread/read", s.handleMarkThreadRead)
	authed.GET("/messages/:id/thread", s.handleThread)
	authed.POST("/invites", s.handleCreateInvite)
	return s, r, general
}

func TestMigrationMentionsAndThreadReadStateBackfill(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pre-upgrade.db")
	raw, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, created_at INTEGER NOT NULL)`,
		`CREATE TABLE channels (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, name TEXT NOT NULL, position INTEGER NOT NULL, created_at INTEGER NOT NULL, permanent INTEGER NOT NULL DEFAULT 0)`,
		`CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id INTEGER NOT NULL, user_id INTEGER NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, edited_at INTEGER, preview TEXT, reply_to_id INTEGER, thread_root_id INTEGER)`,
		`CREATE TABLE read_state (user_id INTEGER NOT NULL, channel_id INTEGER NOT NULL, last_read_message_id INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, channel_id))`,
		`CREATE TABLE mentions (message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, PRIMARY KEY (message_id, user_id))`,
		`INSERT INTO users (id, username, pass_hash, created_at) VALUES (1, 'ana', 'x', 100), (2, 'bob', 'x', 100)`,
		`INSERT INTO channels (id, type, name, position, created_at, permanent) VALUES (1, 'text', 'general', 0, 100, 1), (2, 'dm', 'u:1:2', 0, 100, 0)`,
		`INSERT INTO messages (id, channel_id, user_id, body, created_at, thread_root_id) VALUES
			(1, 1, 1, '@bob old mention', 101, NULL),
			(2, 1, 1, '@bob new mention', 102, NULL),
			(3, 2, 1, 'dm root', 103, NULL),
			(4, 2, 1, 'dm old reply', 104, 3),
			(5, 2, 1, 'dm new reply', 105, 3)`,
		`INSERT INTO read_state (user_id, channel_id, last_read_message_id, updated_at) VALUES (2, 1, 1, 101), (2, 2, 4, 104)`,
		`INSERT INTO mentions (message_id, user_id, kind) VALUES (1, 2, 'direct'), (2, 2, 'direct')`,
	} {
		if _, err := raw.Exec(stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	raw.Close()

	db := OpenDB(path)
	var m1Unread, m2Unread int
	if err := db.QueryRow(`SELECT unread FROM mentions WHERE message_id = 1 AND user_id = 2`).Scan(&m1Unread); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT unread FROM mentions WHERE message_id = 2 AND user_id = 2`).Scan(&m2Unread); err != nil {
		t.Fatal(err)
	}
	if m1Unread != 0 || m2Unread != 1 {
		t.Fatalf("backfill unread = (%d, %d), want (0, 1)", m1Unread, m2Unread)
	}
	var trCursor int64
	if err := db.QueryRow(`SELECT last_read_message_id FROM thread_read_state WHERE user_id = 2 AND thread_root_id = 3`).Scan(&trCursor); err != nil {
		t.Fatal(err)
	}
	if trCursor != 4 {
		t.Fatalf("backfilled thread_read_state = %d, want 4", trCursor)
	}

	if _, err := db.Exec(`UPDATE mentions SET unread = 1 WHERE message_id = 1 AND user_id = 2`); err != nil {
		t.Fatal(err)
	}
	db.Close()

	db2 := OpenDB(path)
	defer db2.Close()
	if err := db2.QueryRow(`SELECT unread FROM mentions WHERE message_id = 1 AND user_id = 2`).Scan(&m1Unread); err != nil {
		t.Fatal(err)
	}
	if m1Unread != 1 {
		t.Fatalf("re-migration overwrote edited mention unread: got %d, want 1", m1Unread)
	}
}

func TestChannelReadPreservesThreadMentionsAndClamps(t *testing.T) {
	s, r, general := notificationServer(t)
	root := s.send(t, r, "ana", general, "root topic")
	reply := s.sendThreadReply(t, r, "ana", general, root, "hey @bob in thread")
	top2 := s.send(t, r, "ana", general, "second top level")
	top3 := s.send(t, r, "ana", general, "@bob third top level")

	s.want(t, r, 400, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), `{"lastReadMessageId":-1}`)
	s.want(t, r, 400, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), `{bad`)

	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), fmt.Sprintf(`{"lastReadMessageId":%d}`, top2))
	ch := s.listed(t, r, "bob", general)
	if ch.unreadCount() != 1 {
		t.Fatalf("unread after partial read = %d, want 1", ch.unreadCount())
	}
	if ch.UnreadMentions == nil || *ch.UnreadMentions != 2 {
		t.Fatalf("unreadMentions after partial read = %v, want 2", ch.UnreadMentions)
	}

	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), fmt.Sprintf(`{"lastReadMessageId":%d}`, top3+999))
	var cursor int64
	if err := s.db.QueryRow(`SELECT last_read_message_id FROM read_state WHERE user_id = 2 AND channel_id = ?`, general).Scan(&cursor); err != nil {
		t.Fatal(err)
	}
	if cursor != top3 {
		t.Fatalf("cursor = %d, want clamped top3 %d", cursor, top3)
	}
	ch = s.listed(t, r, "bob", general)
	if ch.unreadCount() != 0 {
		t.Fatalf("top unread after full read = %d, want 0", ch.unreadCount())
	}
	if ch.UnreadMentions == nil || *ch.UnreadMentions != 1 {
		t.Fatalf("thread mention wiped by channel read: unreadMentions = %v", ch.UnreadMentions)
	}

	list := s.mentions(t, r, "bob", "")
	if len(list.Unread) != 1 || list.Unread[0].ThreadRootID != root || list.Unread[0].Count != 1 {
		t.Fatalf("unexpected unread mentions after channel read: %+v", list.Unread)
	}
	foundThread := false
	for _, m := range list.Mentions {
		if m.Message.ID == reply {
			foundThread = true
			if m.Message.ThreadRootID != root || !m.Unread {
				t.Fatalf("thread mention = %+v, want threadRootId=%d unread=true", m, root)
			}
		}
		if m.Message.ID == top3 && m.Unread {
			t.Fatalf("top3 mention should be read: %+v", m)
		}
	}
	if !foundThread {
		t.Fatalf("missing thread mention in page: %+v", list.Mentions)
	}

	s.send(t, r, "bob", general, "bob replies in channel")
	list = s.mentions(t, r, "bob", "")
	if len(list.Unread) != 1 || list.Unread[0].ThreadRootID != root {
		t.Fatalf("sending top-level message wiped thread mention: %+v", list.Unread)
	}
}

func TestThreadMarkReadAndAccessControl(t *testing.T) {
	s, r, general := notificationServer(t)
	bob1 := testClient(s.hub, 2, "bob")
	bob2 := &client{hub: s.hub, userID: 2, username: "bob", send: make(chan []byte, 8)}
	s.hub.clients[2][bob2] = true
	ana := testClient(s.hub, 1, "ana")
	drain(bob1, bob2, ana)

	root := s.send(t, r, "ana", general, "root")
	r1 := s.sendThreadReply(t, r, "ana", general, root, "@bob first")
	r2 := s.sendThreadReply(t, r, "ana", general, root, "@bob second")
	drain(bob1, bob2, ana)

	s.want(t, r, 400, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", r1), "")
	s.want(t, r, 404, "bob", "POST", "/api/messages/999999/thread/read", "")
	s.want(t, r, 400, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", root), `{"lastReadMessageId":-5}`)

	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", root), fmt.Sprintf(`{"lastReadMessageId":%d}`, r1))
	list := s.mentions(t, r, "bob", "")
	if len(list.Unread) != 1 || list.Unread[0].Count != 1 {
		t.Fatalf("after partial thread read, want 1 unread mention, got %+v", list.Unread)
	}
	for _, c := range []*client{bob1, bob2} {
		evs := ofType(events(t, c), "read_state")
		if len(evs) != 1 || evs[0].ChannelID != general || evs[0].ThreadRootID != root || evs[0].LastReadMessageID != r1 {
			t.Fatalf("unexpected thread read_state event: %+v", evs)
		}
	}
	if len(ofType(events(t, ana), "read_state")) != 0 {
		t.Fatal("ana received bob's thread read_state")
	}

	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", root), "")
	list = s.mentions(t, r, "bob", "")
	if len(list.Unread) != 0 {
		t.Fatalf("after full thread read, want 0 unread mentions, got %+v", list.Unread)
	}

	r3 := s.sendThreadReply(t, r, "ana", general, root, "@bob third")
	_ = r3
	r4 := s.sendThreadReply(t, r, "bob", general, root, "bob replying in thread")
	var trCursor int64
	if err := s.db.QueryRow(`SELECT last_read_message_id FROM thread_read_state WHERE user_id = 2 AND thread_root_id = ?`, root).Scan(&trCursor); err != nil {
		t.Fatal(err)
	}
	if trCursor != r4 {
		t.Fatalf("thread reply cursor = %d, want %d", trCursor, r4)
	}
	if len(s.mentions(t, r, "bob", "").Unread) != 0 {
		t.Fatal("replying in thread should clear author's earlier mentions in that thread")
	}

	group := s.newGroup(t, r, "ana", "2,3")
	gRoot := s.send(t, r, "ana", group.ID, "group root")
	s.sendThreadReply(t, r, "ana", group.ID, gRoot, "group reply")
	s.want(t, r, 403, "dan", "POST", fmt.Sprintf("/api/messages/%d/thread/read", gRoot), "")
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", gRoot), "")
	if n := s.count(t, `SELECT COUNT(*) FROM thread_read_state WHERE user_id = 2 AND thread_root_id = ?`, gRoot); n != 1 {
		t.Fatalf("expected group thread_read_state row, got %d", n)
	}
	s.want(t, r, 204, "bob", "DELETE", fmt.Sprintf("/api/channels/%d/members", group.ID), "")
	if n := s.count(t, `SELECT COUNT(*) FROM thread_read_state WHERE user_id = 2 AND thread_root_id = ?`, gRoot); n != 0 {
		t.Fatalf("leaving group leaked %d thread_read_state rows", n)
	}

	s.want(t, r, 204, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", root), "")
	if n := s.count(t, `SELECT COUNT(*) FROM thread_read_state WHERE thread_root_id = ?`, root); n != 0 {
		t.Fatalf("deleting root leaked %d thread_read_state rows", n)
	}
	_ = r2
}

func TestDMThreadUnread(t *testing.T) {
	s, r, _ := notificationServer(t)
	var dm Channel
	if err := json.Unmarshal(s.want(t, r, 200, "ana", "POST", "/api/dms/2", ""), &dm); err != nil {
		t.Fatal(err)
	}
	root := s.send(t, r, "ana", dm.ID, "dm root")
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", dm.ID), "")
	if ch := s.listed(t, r, "bob", dm.ID); ch.unreadCount() != 0 || ch.UnreadThreads != nil {
		t.Fatalf("after reading dm root: %+v", ch)
	}

	s.sendThreadReply(t, r, "ana", dm.ID, root, "thread reply without mention")
	ch := s.listed(t, r, "bob", dm.ID)
	if ch.unreadCount() != 1 || ch.UnreadThreads == nil || *ch.UnreadThreads != 1 {
		t.Fatalf("after dm thread reply: unread=%d unreadThreads=%v", ch.unreadCount(), ch.UnreadThreads)
	}

	s.send(t, r, "ana", dm.ID, "new top level dm")
	ch = s.listed(t, r, "bob", dm.ID)
	if ch.unreadCount() != 2 || ch.UnreadThreads == nil || *ch.UnreadThreads != 1 {
		t.Fatalf("with top+thread unread: unread=%d unreadThreads=%v", ch.unreadCount(), ch.UnreadThreads)
	}

	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", dm.ID), "")
	ch = s.listed(t, r, "bob", dm.ID)
	if ch.unreadCount() != 1 || ch.UnreadThreads == nil || *ch.UnreadThreads != 1 {
		t.Fatalf("reading dm main feed must keep dm thread unread: unread=%d unreadThreads=%v", ch.unreadCount(), ch.UnreadThreads)
	}

	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", root), "")
	ch = s.listed(t, r, "bob", dm.ID)
	if ch.unreadCount() != 0 || ch.UnreadThreads != nil {
		t.Fatalf("after reading dm thread: unread=%d unreadThreads=%v", ch.unreadCount(), ch.UnreadThreads)
	}
}

func TestEditMentionsUnreadAndDedup(t *testing.T) {
	s, r, general := notificationServer(t)
	bob := testClient(s.hub, 2, "bob")
	cat := testClient(s.hub, 3, "cat")
	drain(bob, cat)

	msgID := s.send(t, r, "ana", general, "initial message")
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")
	s.want(t, r, 204, "cat", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")
	drain(bob, cat)

	s.want(t, r, 200, "ana", "PATCH", fmt.Sprintf("/api/messages/%d", msgID), `{"body":"now pinging @bob"}`)
	bobMentions := ofType(events(t, bob), "mentions")
	if len(bobMentions) != 1 {
		t.Fatalf("bob got %d mentions events on edit, want 1", len(bobMentions))
	}
	list := s.mentions(t, r, "bob", "")
	if len(list.Unread) != 1 || !list.Mentions[0].Unread {
		t.Fatalf("edited mention on already-read message must be unread: %+v", list)
	}

	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")
	if len(ofType(events(t, bob), "mentions")) != 1 {
		t.Fatal("clearing edited mention without advancing cursor should emit mentions WS event")
	}
	if len(s.mentions(t, r, "bob", "").Unread) != 0 {
		t.Fatal("edited mention should be read after channel read")
	}
	drain(bob, cat)

	s.want(t, r, 200, "ana", "PATCH", fmt.Sprintf("/api/messages/%d", msgID), `{"body":"now pinging @bob and @cat"}`)
	if n := len(ofType(events(t, bob), "mentions")); n != 1 {
		t.Fatalf("bob got %d mentions events on second edit, want 1 (deduplicated)", n)
	}
	if len(s.mentions(t, r, "bob", "").Unread) != 0 {
		t.Fatal("second edit must preserve bob's already-read mention state")
	}
	catList := s.mentions(t, r, "cat", "")
	if len(catList.Unread) != 1 || !catList.Mentions[0].Unread {
		t.Fatalf("newly added @cat on edit must be unread: %+v", catList)
	}
}

func TestDeleteThreadRootNotifiesReplyMentions(t *testing.T) {
	s, r, general := notificationServer(t)
	bob := testClient(s.hub, 2, "bob")
	dan := testClient(s.hub, 4, "dan")
	drain(bob, dan)

	root := s.send(t, r, "ana", general, "root for @bob")
	s.sendThreadReply(t, r, "cat", general, root, "reply for @dan")
	drain(bob, dan)

	s.want(t, r, 204, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", root), "")
	if len(ofType(events(t, bob), "mentions")) != 1 {
		t.Fatal("bob did not get mentions invalidation on root delete")
	}
	if len(ofType(events(t, dan), "mentions")) != 1 {
		t.Fatal("dan did not get mentions invalidation when cascaded reply was deleted")
	}
	if len(s.mentions(t, r, "dan", "").Mentions) != 0 {
		t.Fatal("dan's cascaded reply mention survived root delete")
	}
}

func TestMutedMentionsUnreadAndPagination(t *testing.T) {
	s, r, general := notificationServer(t)
	s.setOnline(2)
	m1 := s.send(t, r, "ana", general, "@everyone muted one")
	m2 := s.send(t, r, "ana", general, "@here live one")
	m3 := s.send(t, r, "ana", general, "@bob direct one")

	s.prefs(t, r, "bob", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", general), `{"muteEveryone":true}`)
	list := s.mentions(t, r, "bob", "")
	if len(list.Mentions) != 3 {
		t.Fatalf("expected all 3 mentions in page, got %d", len(list.Mentions))
	}
	byID := map[int64]Mention{}
	for _, n := range list.Mentions {
		byID[n.Message.ID] = n
	}
	if byID[m1].Unread {
		t.Fatal("muted @everyone mention must have unread=false in mentionPage")
	}
	if !byID[m2].Unread || !byID[m3].Unread {
		t.Fatalf("unmuted mentions should stay unread: m2=%v m3=%v", byID[m2].Unread, byID[m3].Unread)
	}
	ch := s.listed(t, r, "bob", general)
	if ch.UnreadMentions == nil || *ch.UnreadMentions != 2 {
		t.Fatalf("channel unreadMentions = %v, want 2", ch.UnreadMentions)
	}
}

func TestWSSlowClientUnregisterAndDedup(t *testing.T) {
	s, _, _ := notificationServer(t)
	slow := &client{hub: s.hub, userID: 2, username: "bob", send: make(chan []byte, 2)}
	s.hub.clients[2] = map[*client]bool{slow: true}

	s.hub.sendTo(event{Type: "mentions"}, 2, 2, 2)
	if len(slow.send) != 1 {
		t.Fatalf("sendTo did not deduplicate userIDs: got %d events, want 1", len(slow.send))
	}
	s.hub.broadcast(event{Type: "mentions"})
	if !s.hub.online(2) {
		t.Fatal("client should still be online at buffer capacity")
	}
	s.hub.broadcast(event{Type: "mentions"})
	if s.hub.online(2) {
		t.Fatal("overflowing slow client must be unregistered")
	}
	for range slow.send {
	}
	if _, ok := <-slow.send; ok {
		t.Fatal("overflowing slow client's send channel must be closed")
	}
}

func TestWSWriteErrorUnregistersClient(t *testing.T) {
	s, r, _ := notificationServer(t)
	r.GET("/api/ws", s.requireAuth, s.handleWS)
	srv := httptest.NewServer(r)
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/ws"
	hdr := http.Header{"Cookie": {cookieName + "=" + s.sign("bob")}}
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, hdr)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for !s.hub.online(2) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !s.hub.online(2) {
		t.Fatal("bob did not register")
	}
	_ = conn.Close()
	s.hub.sendTo(event{Type: "mentions"}, 2)
	deadline = time.Now().Add(2 * time.Second)
	for s.hub.online(2) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if s.hub.online(2) {
		t.Fatal("bob stayed registered after connection close")
	}
}

func TestChannelMetadataWSEventsOmitUnread(t *testing.T) {
	s, r, general := notificationServer(t)
	bob := testClient(s.hub, 2, "bob")
	drain(bob)

	s.want(t, r, 200, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/topic", general), `{"topic":"alerts"}`)
	raw := string(<-bob.send)
	if strings.Contains(raw, `"unread"`) {
		t.Fatalf("topic WS event must omit unread: %s", raw)
	}

	group := s.newGroup(t, r, "ana", "2,3")
	drain(bob)
	s.want(t, r, 204, "ana", "POST", fmt.Sprintf("/api/channels/%d/members", group.ID), `{"userId":4}`)
	raw = string(<-bob.send)
	if strings.Contains(raw, `"unread"`) {
		t.Fatalf("group membership WS event must omit unread: %s", raw)
	}
}

func TestOpenDMBroadcastsChannelEvent(t *testing.T) {
	s, r, _ := notificationServer(t)
	ana := testClient(s.hub, 1, "ana")
	bob := testClient(s.hub, 2, "bob")
	cat := testClient(s.hub, 3, "cat")
	drain(ana, bob, cat)

	s.want(t, r, 200, "ana", "POST", "/api/dms/2", "")
	anaEvs := ofType(events(t, ana), "channel")
	bobEvs := ofType(events(t, bob), "channel")
	if len(anaEvs) != 1 || anaEvs[0].Channel == nil || anaEvs[0].Channel.Name != "bob" || anaEvs[0].Channel.Unread != nil {
		t.Fatalf("ana DM channel event = %+v", anaEvs)
	}
	if len(bobEvs) != 1 || bobEvs[0].Channel == nil || bobEvs[0].Channel.Name != "ana" || bobEvs[0].Channel.Unread != nil {
		t.Fatalf("bob DM channel event = %+v", bobEvs)
	}
	if len(events(t, cat)) != 0 {
		t.Fatal("non-participant cat got DM channel event")
	}

	s.want(t, r, 200, "ana", "POST", "/api/dms/2", "")
	if len(events(t, ana)) != 0 || len(events(t, bob)) != 0 {
		t.Fatal("re-opening existing DM should not broadcast duplicate channel events")
	}
}

func TestClaimSeedsReadState(t *testing.T) {
	s, r, general := notificationServer(t)
	s.want(t, r, 200, "ana", "POST", "/api/channels", `{"type":"text","name":"ops"}`)
	ops := s.channelID(t, "ops")
	root := s.send(t, r, "ana", general, "old general msg")
	s.sendThreadReply(t, r, "ana", general, root, "old thread reply")
	opsMsg := s.send(t, r, "ana", ops, "old ops msg")

	var inv struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(s.want(t, r, 200, "ana", "POST", "/api/invites", ""), &inv); err != nil {
		t.Fatal(err)
	}
	w := s.request(r, "", "POST", "/api/claim", fmt.Sprintf(`{"token":%q,"username":"eve","password":"password123"}`, inv.Token))
	if w.Code != http.StatusOK {
		t.Fatalf("claim: %d %s", w.Code, w.Body)
	}
	var eveID int64
	if err := s.db.QueryRow(`SELECT id FROM users WHERE username = 'eve'`).Scan(&eveID); err != nil {
		t.Fatal(err)
	}
	s.db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('eve', ?, ?)`, eveID, int64(1)<<40)

	if ch := s.listed(t, r, "eve", general); ch == nil || ch.unreadCount() != 0 {
		t.Fatalf("new user general unread = %+v, want 0", ch)
	}
	if ch := s.listed(t, r, "eve", ops); ch == nil || ch.unreadCount() != 0 {
		t.Fatalf("new user ops unread = %+v, want 0", ch)
	}
	var generalCursor, opsCursor int64
	s.db.QueryRow(`SELECT last_read_message_id FROM read_state WHERE user_id = ? AND channel_id = ?`, eveID, general).Scan(&generalCursor)
	s.db.QueryRow(`SELECT last_read_message_id FROM read_state WHERE user_id = ? AND channel_id = ?`, eveID, ops).Scan(&opsCursor)
	if generalCursor != root || opsCursor != opsMsg {
		t.Fatalf("seeded cursors = (%d, %d), want (%d, %d)", generalCursor, opsCursor, root, opsMsg)
	}

	s.send(t, r, "ana", general, "after eve joined")
	if ch := s.listed(t, r, "eve", general); ch.unreadCount() != 1 {
		t.Fatalf("eve unread after new message = %d, want 1", ch.unreadCount())
	}
}

func TestMentionParserMarkdownAndURLs(t *testing.T) {
	s, r, general := notificationServer(t)
	s.db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (5, 'ana_dev', 'x', 0)`)
	s.db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('ana_dev', 5, ?)`, int64(1)<<40)

	ignored := []string{
		"check `@bob` inline",
		"check ``@bob`` double backticks",
		"```\n@bob inside fence\n```",
		"~~~\n@bob inside tilde fence\n~~~",
		"see https://example.com/@bob/profile",
		"see http://example.com/@bob and [link](https://example.com/@cat)",
		"not foo_@bob or @bob_ or x@bob or mail@bob.com",
	}
	for _, body := range ignored {
		raw, _ := json.Marshal(map[string]string{"body": body})
		s.want(t, r, 200, "ana", "POST", fmt.Sprintf("/api/channels/%d/messages", general), string(raw))
	}
	s.wantKinds(t, r, nil)

	matched := []struct {
		body string
		user string
	}{
		{"_@bob_", "bob"},
		{"__@bob__", "bob"},
		{"_hey @bob_", "bob"},
		{"**@bob**", "bob"},
		{"(@bob) and @bob's and @BOB,", "bob"},
		{"_@ana_dev_", "ana_dev"},
		{"hi @ana_dev", "ana_dev"},
	}
	for _, tc := range matched {
		s.db.Exec(`DELETE FROM mentions`)
		raw, _ := json.Marshal(map[string]string{"body": tc.body})
		s.want(t, r, 200, "ana", "POST", fmt.Sprintf("/api/channels/%d/messages", general), string(raw))
		list := s.mentions(t, r, tc.user, "")
		if len(list.Mentions) != 1 || list.Mentions[0].Kind != "direct" {
			t.Fatalf("body %q did not mention %s: %+v", tc.body, tc.user, list.Mentions)
		}
	}
}

func TestReadEndpointsRejectForeignIDsAndClampDeleted(t *testing.T) {
	s, r, general := notificationServer(t)
	s.want(t, r, 200, "ana", "POST", "/api/channels", `{"type":"text","name":"other"}`)
	other := s.channelID(t, "other")

	gRoot1 := s.send(t, r, "ana", general, "general root 1")
	gReply1 := s.sendThreadReply(t, r, "ana", general, gRoot1, "general reply 1")
	gRoot2 := s.send(t, r, "ana", general, "general root 2")
	gReply2 := s.sendThreadReply(t, r, "ana", general, gRoot2, "general reply 2")
	oMsg := s.send(t, r, "ana", other, "other channel msg")

	s.want(t, r, 400, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), fmt.Sprintf(`{"lastReadMessageId":%d}`, oMsg))
	s.want(t, r, 400, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), fmt.Sprintf(`{"lastReadMessageId":%d}`, gReply1))
	if n := s.count(t, `SELECT COUNT(*) FROM read_state WHERE user_id = 2 AND channel_id = ?`, general); n != 0 {
		t.Fatalf("invalid channel read mutated read_state: %d rows", n)
	}

	s.want(t, r, 400, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", gRoot1), fmt.Sprintf(`{"lastReadMessageId":%d}`, gRoot1))
	s.want(t, r, 400, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", gRoot1), fmt.Sprintf(`{"lastReadMessageId":%d}`, gReply2))
	s.want(t, r, 400, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", gRoot1), fmt.Sprintf(`{"lastReadMessageId":%d}`, oMsg))
	if n := s.count(t, `SELECT COUNT(*) FROM thread_read_state WHERE user_id = 2 AND thread_root_id = ?`, gRoot1); n != 0 {
		t.Fatalf("invalid thread read mutated thread_read_state: %d rows", n)
	}

	gTop3 := s.send(t, r, "ana", general, "to be deleted")
	s.want(t, r, 204, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", gTop3), "")
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), fmt.Sprintf(`{"lastReadMessageId":%d}`, gTop3))
	var chCursor int64
	if err := s.db.QueryRow(`SELECT last_read_message_id FROM read_state WHERE user_id = 2 AND channel_id = ?`, general).Scan(&chCursor); err != nil {
		t.Fatal(err)
	}
	if chCursor != gRoot2 {
		t.Fatalf("channel cursor after deleted-id read = %d, want %d", chCursor, gRoot2)
	}
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), fmt.Sprintf(`{"lastReadMessageId":%d}`, gRoot1))
	if err := s.db.QueryRow(`SELECT last_read_message_id FROM read_state WHERE user_id = 2 AND channel_id = ?`, general).Scan(&chCursor); err != nil {
		t.Fatal(err)
	}
	if chCursor != gRoot2 {
		t.Fatalf("channel cursor regressed from %d to %d", gRoot2, chCursor)
	}

	gReplyDel := s.sendThreadReply(t, r, "ana", general, gRoot1, "reply to delete")
	s.want(t, r, 204, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", gReplyDel), "")
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/messages/%d/thread/read", gRoot1), fmt.Sprintf(`{"lastReadMessageId":%d}`, gReplyDel))
	var trCursor int64
	if err := s.db.QueryRow(`SELECT last_read_message_id FROM thread_read_state WHERE user_id = 2 AND thread_root_id = ?`, gRoot1).Scan(&trCursor); err != nil {
		t.Fatal(err)
	}
	if trCursor != gReply1 {
		t.Fatalf("thread cursor after deleted-reply read = %d, want %d", trCursor, gReply1)
	}
}

func TestEditMentionUpgradeMarksUnread(t *testing.T) {
	s, r, general := notificationServer(t)
	s.setOnline(2)
	s.prefs(t, r, "bob", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", general), `{"muteEveryone":true}`)

	m1 := s.send(t, r, "ana", general, "@everyone muted announcement")
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")
	if len(s.mentions(t, r, "bob", "").Unread) != 0 {
		t.Fatal("expected 0 unread mentions before edit")
	}
	s.want(t, r, 200, "ana", "PATCH", fmt.Sprintf("/api/messages/%d", m1), `{"body":"@everyone muted announcement @bob"}`)
	list := s.mentions(t, r, "bob", "")
	if len(list.Unread) != 1 || list.Unread[0].Kind != "direct" || !list.Mentions[0].Unread {
		t.Fatalf("upgrading muted @everyone to direct @bob must mark unread: %+v", list)
	}
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")

	m2 := s.send(t, r, "ana", general, "@everyone another muted note")
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")
	s.want(t, r, 200, "ana", "PATCH", fmt.Sprintf("/api/messages/%d", m2), `{"body":"@here live note"}`)
	list = s.mentions(t, r, "bob", "")
	if len(list.Unread) != 1 || list.Unread[0].Kind != "here" || !list.Mentions[0].Unread {
		t.Fatalf("upgrading muted @everyone to unmuted @here must mark unread: %+v", list)
	}
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")

	m3 := s.send(t, r, "ana", general, "@bob direct ping")
	s.want(t, r, 204, "bob", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")
	s.want(t, r, 200, "ana", "PATCH", fmt.Sprintf("/api/messages/%d", m3), `{"body":"@here general ping"}`)
	if len(s.mentions(t, r, "bob", "").Unread) != 0 {
		t.Fatalf("downgrading read direct mention must preserve read state: %+v", s.mentions(t, r, "bob", "").Unread)
	}
}

func TestWSSetVoiceIgnoresUnregisteredClient(t *testing.T) {
	s, _, _ := notificationServer(t)
	var voiceID int64
	if err := s.db.QueryRow(`SELECT id FROM channels WHERE type = 'voice' LIMIT 1`).Scan(&voiceID); err != nil {
		t.Fatal(err)
	}
	cl := &client{hub: s.hub, userID: 2, username: "bob", send: make(chan []byte, 1)}
	s.hub.register(cl)
	s.hub.unregister(cl)

	s.hub.joinVoice(cl, voiceID, false, false)
	if s.hub.voiceOccupied(voiceID) {
		t.Fatal("unregistered client leaked into hub.voice")
	}
	if len(s.hub.voiceUsers()) != 0 {
		t.Fatalf("unexpected voiceUsers after unregistered joinVoice: %+v", s.hub.voiceUsers())
	}
}
