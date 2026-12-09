package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

type searchPageResp struct {
	Results []SearchResult `json:"results"`
	HasMore bool           `json:"hasMore"`
}

func searchServer(t *testing.T) (*Server, *gin.Engine, int64) {
	s, r := groupServer(t)
	authed := r.Group("/api", s.requireAuth)
	authed.GET("/search", s.handleSearch)
	authed.POST("/dms/:userId", s.handleOpenDM)
	authed.GET("/messages/:id/thread", s.handleThread)
	return s, r, s.channelID(t, "general")
}

func (s *Server) search(t *testing.T, r *gin.Engine, username string, params url.Values) searchPageResp {
	t.Helper()
	path := "/api/search"
	if len(params) > 0 {
		path += "?" + params.Encode()
	}
	var resp searchPageResp
	if err := json.Unmarshal(s.want(t, r, 200, username, "GET", path, ""), &resp); err != nil {
		t.Fatal(err)
	}
	return resp
}

func (s *Server) sendThreadReply(t *testing.T, r *gin.Engine, username string, channelID, rootID int64, body string) int64 {
	t.Helper()
	var m Message
	path := fmt.Sprintf("/api/channels/%d/messages", channelID)
	payload, _ := json.Marshal(sendMessageRequest{Body: body, ThreadRootID: rootID})
	if err := json.Unmarshal(s.want(t, r, 200, username, "POST", path, string(payload)), &m); err != nil {
		t.Fatal(err)
	}
	return m.ID
}

func TestSearchBasicAndThreads(t *testing.T) {
	s, r, general := searchServer(t)
	s.db.Exec(`INSERT INTO channels (id, type, name, position, created_at) VALUES (20, 'text', 'dev', 2, 0)`)

	rootID := s.send(t, r, "ana", general, "Let us discuss long lived claude tokens")
	replyID := s.sendThreadReply(t, r, "bob", general, rootID, "I created a claude token in staging")
	otherID := s.send(t, r, "cat", 20, "unrelated coffee chat")

	res := s.search(t, r, "ana", url.Values{"q": {"claude"}})
	if len(res.Results) != 2 || res.HasMore {
		t.Fatalf("want 2 results for claude, got %d (hasMore=%v)", len(res.Results), res.HasMore)
	}
	if res.Results[0].Message.ID != replyID || res.Results[0].Message.ThreadRootID != rootID {
		t.Fatalf("first result should be thread reply %d (root %d), got %+v", replyID, rootID, res.Results[0].Message)
	}
	if res.Results[1].Message.ID != rootID || res.Results[1].Message.ThreadCount != 1 {
		t.Fatalf("second result should be root %d with threadCount 1, got %+v", rootID, res.Results[1].Message)
	}
	if res.Results[0].Channel.Name != "general" || res.Results[0].Channel.Type != "text" {
		t.Fatalf("unexpected channel metadata: %+v", res.Results[0].Channel)
	}

	prefix := s.search(t, r, "ana", url.Values{"q": {"claud tok"}})
	if len(prefix.Results) != 2 {
		t.Fatalf("prefix multi-term search: got %d, want 2", len(prefix.Results))
	}

	phrase := s.search(t, r, "ana", url.Values{"q": {`"long lived"`}})
	if len(phrase.Results) != 1 || phrase.Results[0].Message.ID != rootID {
		t.Fatalf("phrase search: got %+v", phrase.Results)
	}

	devOnly := s.search(t, r, "ana", url.Values{"q": {"coffee"}, "channel": {"20"}})
	if len(devOnly.Results) != 1 || devOnly.Results[0].Message.ID != otherID || devOnly.Results[0].Channel.Name != "dev" {
		t.Fatalf("channel filtered search: got %+v", devOnly.Results)
	}
}

func TestSearchSpecialCharacters(t *testing.T) {
	s, r, general := searchServer(t)

	idIssue := s.send(t, r, "ana", general, "Working on issue #39 with foo-bar and archive.zip")
	idCpp := s.send(t, r, "bob", general, "C++ OR NOT AND NEAR @ana 👍")
	idMention := s.send(t, r, "cat", general, "just 390 apples and cat")

	cases := []struct {
		query string
		want  []int64
	}{
		{"#39", []int64{idIssue}},
		{"foo-bar", []int64{idIssue}},
		{".zip", []int64{idIssue}},
		{"c++", []int64{idCpp}},
		{"OR NOT AND NEAR", []int64{idCpp}},
		{"@ana", []int64{idCpp}},
		{"👍", []int64{idCpp}},
		{`"unmatched quote`, nil},
		{`""`, nil},
		{"   ", nil},
		{"390", []int64{idMention}},
		{"foo\x00bar", nil},
		{"#39\x00", []int64{idIssue}},
		{"\x00", nil},
	}
	for _, tc := range cases {
		res := s.search(t, r, "ana", url.Values{"q": {tc.query}})
		var got []int64
		for _, item := range res.Results {
			got = append(got, item.Message.ID)
		}
		if fmt.Sprint(got) != fmt.Sprint(tc.want) {
			t.Errorf("query %q: got %v, want %v", tc.query, got, tc.want)
		}
	}

	longQ := strings.Repeat("a", maxSearchQueryRunes+1)
	s.want(t, r, http.StatusBadRequest, "ana", "GET", "/api/search?q="+longQ, "")
}

func TestSearchAccessControl(t *testing.T) {
	s, r, general := searchServer(t)

	s.send(t, r, "ana", general, "secretword in public")

	var dm Channel
	if err := json.Unmarshal(s.want(t, r, 200, "ana", "POST", "/api/dms/2", ""), &dm); err != nil {
		t.Fatal(err)
	}
	dmMsg := s.send(t, r, "ana", dm.ID, "secretword in dm")

	grp := s.newGroup(t, r, "ana", "2,3")
	grpMsg := s.send(t, r, "cat", grp.ID, "secretword in group")

	anaRes := s.search(t, r, "ana", url.Values{"q": {"secretword"}})
	if len(anaRes.Results) != 3 {
		t.Fatalf("ana should see 3 matches, got %d", len(anaRes.Results))
	}
	if anaRes.Results[0].Message.ID != grpMsg || anaRes.Results[0].Channel.Name != "bob, cat" {
		t.Fatalf("ana group result: %+v", anaRes.Results[0])
	}
	if anaRes.Results[1].Message.ID != dmMsg || anaRes.Results[1].Channel.Name != "bob" {
		t.Fatalf("ana dm result: %+v", anaRes.Results[1])
	}

	danRes := s.search(t, r, "dan", url.Values{"q": {"secretword"}})
	if len(danRes.Results) != 1 || danRes.Results[0].Channel.ID != general {
		t.Fatalf("dan must only see public channel, got %+v", danRes.Results)
	}

	catRes := s.search(t, r, "cat", url.Values{"q": {"secretword"}})
	if len(catRes.Results) != 2 {
		t.Fatalf("cat should see public and group only, got %+v", catRes.Results)
	}

	s.want(t, r, http.StatusForbidden, "dan", "GET", fmt.Sprintf("/api/search?q=secretword&channel=%d", dm.ID), "")
	s.want(t, r, http.StatusForbidden, "dan", "GET", fmt.Sprintf("/api/search?q=secretword&channel=%d", grp.ID), "")
	s.want(t, r, http.StatusForbidden, "cat", "GET", fmt.Sprintf("/api/search?q=secretword&channel=%d", dm.ID), "")

	var voiceID int64
	if err := s.db.QueryRow(`SELECT id FROM channels WHERE type = 'voice'`).Scan(&voiceID); err != nil {
		t.Fatal(err)
	}
	s.want(t, r, http.StatusBadRequest, "ana", "GET", fmt.Sprintf("/api/search?q=secretword&channel=%d", voiceID), "")
	s.want(t, r, http.StatusBadRequest, "ana", "GET", "/api/search?q=secretword&channel=abc", "")
	s.want(t, r, http.StatusNotFound, "ana", "GET", "/api/search?q=secretword&channel=99999", "")

	s.want(t, r, http.StatusNoContent, "bob", "DELETE", fmt.Sprintf("/api/channels/%d/members", grp.ID), "")
	bobRes := s.search(t, r, "bob", url.Values{"q": {"secretword"}})
	if len(bobRes.Results) != 2 {
		t.Fatalf("after leaving group, bob should see 2 matches (public + dm), got %d", len(bobRes.Results))
	}

	s.want(t, r, http.StatusNoContent, "ana", "POST", fmt.Sprintf("/api/channels/%d/members", grp.ID), `{"userId":4}`)
	danAfter := s.search(t, r, "dan", url.Values{"q": {"secretword"}})
	if len(danAfter.Results) != 2 {
		t.Fatalf("after joining group, dan should see 2 matches, got %d", len(danAfter.Results))
	}
}

func TestSearchFiltersAndMutations(t *testing.T) {
	s, r, general := searchServer(t)
	s.db.Exec(`INSERT INTO channels (id, type, name, position, created_at) VALUES (30, 'text', 'ops', 2, 0)`)

	id1 := s.send(t, r, "ana", general, "deploy alpha")
	id2 := s.send(t, r, "bob", general, "deploy beta")
	id3 := s.send(t, r, "ana", 30, "deploy gamma")

	byAuthor := s.search(t, r, "ana", url.Values{"q": {"deploy"}, "author": {"ANA"}})
	if len(byAuthor.Results) != 2 || byAuthor.Results[0].Message.ID != id3 || byAuthor.Results[1].Message.ID != id1 {
		t.Fatalf("author filter: got %+v", byAuthor.Results)
	}

	byBoth := s.search(t, r, "ana", url.Values{"author": {"@bob"}, "channel": {fmt.Sprint(general)}})
	if len(byBoth.Results) != 1 || byBoth.Results[0].Message.ID != id2 {
		t.Fatalf("author+channel without q: got %+v", byBoth.Results)
	}

	missingAuthor := s.search(t, r, "ana", url.Values{"author": {"nobody"}})
	if len(missingAuthor.Results) != 0 {
		t.Fatalf("unknown author should return empty, got %+v", missingAuthor.Results)
	}

	s.want(t, r, 200, "ana", "PATCH", fmt.Sprintf("/api/messages/%d", id1), `{"body":"rollback alpha"}`)
	if got := s.search(t, r, "ana", url.Values{"q": {"deploy"}}); len(got.Results) != 2 {
		t.Fatalf("after edit, deploy should match 2, got %d", len(got.Results))
	}
	if got := s.search(t, r, "ana", url.Values{"q": {"rollback"}}); len(got.Results) != 1 || got.Results[0].Message.ID != id1 {
		t.Fatalf("after edit, rollback should match id1, got %+v", got.Results)
	}

	replyID := s.sendThreadReply(t, r, "bob", general, id1, "rollback reply")
	if got := s.search(t, r, "ana", url.Values{"q": {"rollback"}}); len(got.Results) != 2 || got.Results[0].Message.ID != replyID {
		t.Fatalf("with reply, rollback should match 2, got %+v", got.Results)
	}
	s.want(t, r, 204, "ana", "DELETE", fmt.Sprintf("/api/messages/%d", id1), "")
	if got := s.search(t, r, "ana", url.Values{"q": {"rollback"}}); len(got.Results) != 0 {
		t.Fatalf("after root delete, rollback should match 0, got %+v", got.Results)
	}

	s.want(t, r, 204, "ana", "DELETE", "/api/channels/30", "")
	if got := s.search(t, r, "ana", url.Values{"q": {"gamma"}}); len(got.Results) != 0 {
		t.Fatalf("after channel delete, gamma should match 0, got %+v", got.Results)
	}
}

func TestSearchPagination(t *testing.T) {
	s, r, general := searchServer(t)
	var ids []int64
	for i := 0; i < searchPage+15; i++ {
		ids = append(ids, s.send(t, r, "ana", general, fmt.Sprintf("needle item %d", i)))
	}
	first := s.search(t, r, "ana", url.Values{"q": {"needle"}})
	if len(first.Results) != searchPage || !first.HasMore {
		t.Fatalf("first page: len=%d hasMore=%v", len(first.Results), first.HasMore)
	}
	if first.Results[0].Message.ID != ids[len(ids)-1] {
		t.Fatalf("newest first expected %d, got %d", ids[len(ids)-1], first.Results[0].Message.ID)
	}
	lastID := first.Results[len(first.Results)-1].Message.ID
	second := s.search(t, r, "ana", url.Values{"q": {"needle"}, "before": {fmt.Sprint(lastID)}})
	if len(second.Results) != 15 || second.HasMore {
		t.Fatalf("second page: len=%d hasMore=%v", len(second.Results), second.HasMore)
	}
	if second.Results[14].Message.ID != ids[0] {
		t.Fatalf("oldest expected %d, got %d", ids[0], second.Results[14].Message.ID)
	}
}

func TestMessagesAroundAndAfter(t *testing.T) {
	s, r, general := searchServer(t)
	var ids []int64
	for i := 0; i < 140; i++ {
		ids = append(ids, s.send(t, r, "ana", general, fmt.Sprintf("msg %d", i)))
	}

	type msgPage struct {
		Messages []Message `json:"messages"`
		HasMore  bool      `json:"hasMore"`
		HasNewer bool      `json:"hasNewer"`
	}

	var aroundMid msgPage
	path := fmt.Sprintf("/api/channels/%d/messages?around=%d", general, ids[60])
	if err := json.Unmarshal(s.want(t, r, 200, "ana", "GET", path, ""), &aroundMid); err != nil {
		t.Fatal(err)
	}
	if !aroundMid.HasMore || !aroundMid.HasNewer || len(aroundMid.Messages) != messagePage {
		t.Fatalf("around mid: len=%d hasMore=%v hasNewer=%v", len(aroundMid.Messages), aroundMid.HasMore, aroundMid.HasNewer)
	}
	if aroundMid.Messages[0].ID != ids[11] || aroundMid.Messages[len(aroundMid.Messages)-1].ID != ids[110] {
		t.Fatalf("around mid range: %d..%d, want %d..%d",
			aroundMid.Messages[0].ID, aroundMid.Messages[len(aroundMid.Messages)-1].ID, ids[11], ids[110])
	}

	var afterPage msgPage
	afterPath := fmt.Sprintf("/api/channels/%d/messages?after=%d", general, ids[110])
	if err := json.Unmarshal(s.want(t, r, 200, "ana", "GET", afterPath, ""), &afterPage); err != nil {
		t.Fatal(err)
	}
	if afterPage.HasNewer || len(afterPage.Messages) != 29 {
		t.Fatalf("after page: len=%d hasNewer=%v", len(afterPage.Messages), afterPage.HasNewer)
	}
	if afterPage.Messages[0].ID != ids[111] || afterPage.Messages[28].ID != ids[139] {
		t.Fatalf("after range: %d..%d", afterPage.Messages[0].ID, afterPage.Messages[28].ID)
	}

	var aroundStart msgPage
	startPath := fmt.Sprintf("/api/channels/%d/messages?around=%d", general, ids[5])
	if err := json.Unmarshal(s.want(t, r, 200, "ana", "GET", startPath, ""), &aroundStart); err != nil {
		t.Fatal(err)
	}
	if aroundStart.HasMore || !aroundStart.HasNewer || aroundStart.Messages[0].ID != ids[0] {
		t.Fatalf("around start: len=%d hasMore=%v hasNewer=%v first=%d",
			len(aroundStart.Messages), aroundStart.HasMore, aroundStart.HasNewer, aroundStart.Messages[0].ID)
	}
}

func TestSearchLegacyDBMigration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	legacySchema := `
	CREATE TABLE users (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		username TEXT NOT NULL UNIQUE,
		pass_hash TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		status TEXT NOT NULL DEFAULT ''
	);
	CREATE TABLE channels (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		type TEXT NOT NULL,
		name TEXT NOT NULL,
		topic TEXT NOT NULL DEFAULT '',
		position INTEGER NOT NULL,
		created_at INTEGER NOT NULL,
		permanent INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE messages (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		channel_id INTEGER NOT NULL,
		user_id INTEGER NOT NULL,
		body TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		edited_at INTEGER,
		reply_to_id INTEGER,
		thread_root_id INTEGER
	);
	`
	if _, err := raw.Exec(legacySchema); err != nil {
		t.Fatal(err)
	}
	raw.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (1, 'ana', 'x', 0), (2, 'bob', 'x', 0)`)
	raw.Exec(`INSERT INTO channels (id, type, name, position, created_at, permanent) VALUES (1, 'text', 'general', 0, 0, 1), (2, 'voice', 'general', 1, 0, 1)`)
	raw.Exec(`INSERT INTO messages (id, channel_id, user_id, body, created_at) VALUES (10, 1, 1, 'historical migration payload', 100)`)
	raw.Exec(`INSERT INTO messages (id, channel_id, user_id, body, created_at, thread_root_id) VALUES (11, 1, 2, 'historical thread payload', 101, 10)`)
	raw.Close()

	db := OpenDB(path)
	db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('ana', 1, ?)`, int64(1)<<40)
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	s := &Server{cfg: cfg, db: db, hub: newHub(db)}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Group("/api", s.requireAuth).GET("/search", s.handleSearch)

	res := s.search(t, r, "ana", url.Values{"q": {"historical"}})
	if len(res.Results) != 2 || res.Results[0].Message.ID != 11 || res.Results[1].Message.ID != 10 {
		t.Fatalf("migrated db search failed: %+v", res.Results)
	}
	db.Close()

	db2 := OpenDB(path)
	defer db2.Close()
	s2 := &Server{cfg: cfg, db: db2, hub: newHub(db2)}
	r2 := gin.New()
	r2.Group("/api", s2.requireAuth).GET("/search", s2.handleSearch)
	res2 := s2.search(t, r2, "ana", url.Values{"q": {"migration"}})
	if len(res2.Results) != 1 || res2.Results[0].Message.ID != 10 {
		t.Fatalf("re-migrated db search failed: %+v", res2.Results)
	}
}
