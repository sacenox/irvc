package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
)

func prefsServer(t *testing.T) (*Server, *gin.Engine, int64) {
	s, r, general := mentionServer(t)
	authed := r.Group("/api", s.requireAuth)
	authed.GET("/settings", s.handleGetSettings)
	authed.PATCH("/settings", s.handleUpdateSettings)
	authed.POST("/settings/import", s.handleImportSettings)
	authed.PATCH("/channels/:id/prefs", s.handleUpdateChannelPrefs)
	return s, r, general
}

type prefsReply struct {
	Settings map[string]any `json:"settings"`
	Channels []channelPrefs `json:"channels"`
}

func (s *Server) prefs(t *testing.T, r *gin.Engine, username, method, path, body string) prefsReply {
	t.Helper()
	var reply prefsReply
	if err := json.Unmarshal(s.want(t, r, 200, username, method, path, body), &reply); err != nil {
		t.Fatal(err)
	}
	return reply
}

func (s *Server) count(t *testing.T, query string, args ...any) int {
	t.Helper()
	var n int
	if err := s.db.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func events(t *testing.T, c *client) []event {
	t.Helper()
	out := []event{}
	for len(c.send) > 0 {
		var ev event
		if err := json.Unmarshal(<-c.send, &ev); err != nil {
			t.Fatal(err)
		}
		out = append(out, ev)
	}
	return out
}

func ofType(evs []event, kind string) []event {
	out := []event{}
	for _, ev := range evs {
		if ev.Type == kind {
			out = append(out, ev)
		}
	}
	return out
}

func TestMigrationAddsPrefTables(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	old, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, created_at INTEGER NOT NULL)`,
		`INSERT INTO users (username, pass_hash, created_at) VALUES ('ana', 'x', 0)`,
	} {
		if _, err := old.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	old.Close()
	for range 2 {
		db := OpenDB(path)
		s := &Server{db: db}
		if n := s.count(t, `SELECT COUNT(*) FROM users WHERE username = 'ana'`); n != 1 {
			t.Fatalf("users after migration: %d", n)
		}
		s.count(t, `SELECT COUNT(*) FROM user_settings`)
		s.count(t, `SELECT COUNT(*) FROM channel_prefs`)
		db.Close()
	}
}

func TestSettingsPersistAndMerge(t *testing.T) {
	s, r, _ := prefsServer(t)
	if got := s.prefs(t, r, "ana", "GET", "/api/settings", ""); got.Settings != nil || len(got.Channels) != 0 {
		t.Fatalf("new user has %+v", got)
	}
	theme := `{"mode":"dark","preset":"custom","base":"tuxedo","overrides":{"light":{},"dark":{"bg":"#000000","accentFg":"#fff"}},"scheme":null,"skittles":true}`
	s.prefs(t, r, "ana", "PATCH", "/api/settings", `{"theme":`+theme+`,"fontSize":19}`)
	s.prefs(t, r, "ana", "PATCH", "/api/settings", `{"joinSound":false}`)
	s.prefs(t, r, "ana", "PATCH", "/api/settings", `{"theme":{"mode":"light","preset":"tuxedo","base":"tuxedo","overrides":{"light":{},"dark":{}},"scheme":null,"skittles":false}}`)
	got := s.prefs(t, r, "ana", "GET", "/api/settings", "").Settings
	if got["fontSize"] != 19.0 || got["joinSound"] != false || got["theme"].(map[string]any)["mode"] != "light" {
		t.Fatalf("settings %+v", got)
	}
	dark := got["theme"].(map[string]any)["overrides"].(map[string]any)["dark"].(map[string]any)
	if len(dark) != 0 {
		t.Fatalf("theme was merged instead of replaced: %v", dark)
	}
	if other := s.prefs(t, r, "bob", "GET", "/api/settings", ""); other.Settings != nil {
		t.Fatalf("bob sees ana's settings: %+v", other)
	}
}

func TestSettingsValidation(t *testing.T) {
	s, r, general := prefsServer(t)
	theme := func(mode, preset, color string) string {
		return fmt.Sprintf(`{"theme":{"mode":%q,"preset":%q,"base":"tuxedo","overrides":{"light":{"bg":%q},"dark":{}},"scheme":null,"skittles":false}}`, mode, preset, color)
	}
	for _, body := range []string{
		``, `[]`, `{}`,
		`{"micDeviceId":"x"}`,
		`{"fontSize":99}`,
		`{"fontSize":"big"}`,
		`{"font":"comic"}`,
		`{"monoFont":"figtree"}`,
		theme("dim", "tuxedo", "#000000"),
		theme("dark", "Bad Name", "#000000"),
		theme("dark", "tuxedo", "url(x)"),
	} {
		s.want(t, r, 400, "ana", "PATCH", "/api/settings", body)
	}
	s.want(t, r, 400, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", general), `{}`)
	s.want(t, r, 400, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", general), `{"level":1}`)
	s.want(t, r, 404, "ana", "PATCH", "/api/channels/999/prefs", `{"muteHere":true}`)
	group := s.newGroup(t, r, "bob", "3,4")
	s.want(t, r, 404, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", group.ID), `{"muteHere":true}`)
	if n := s.count(t, `SELECT (SELECT COUNT(*) FROM user_settings) + (SELECT COUNT(*) FROM channel_prefs)`); n != 0 {
		t.Fatalf("rejected requests stored %d rows", n)
	}
}

func TestSettingsImportOnlyOnce(t *testing.T) {
	s, r, general := prefsServer(t)
	group := s.newGroup(t, r, "bob", "3,4")
	channels := fmt.Sprintf(`"channels":[{"channelId":%d,"muteHere":true},{"channelId":%d,"hidden":true},{"channelId":999,"hidden":true}]`, general, group.ID)
	got := s.prefs(t, r, "ana", "POST", "/api/settings/import", `{"settings":{"fontSize":20},`+channels+`}`)
	if got.Settings["fontSize"] != 20.0 || len(got.Channels) != 1 || got.Channels[0] != (channelPrefs{ChannelID: general, MuteHere: true}) {
		t.Fatalf("import %+v", got)
	}
	s.prefs(t, r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", general), `{"muteHere":false}`)
	got = s.prefs(t, r, "ana", "POST", "/api/settings/import", `{"settings":{"fontSize":13},`+channels+`}`)
	if got.Settings["fontSize"] != 20.0 || got.Channels[0].MuteHere {
		t.Fatalf("second import overwrote server state: %+v", got)
	}
}

func TestPrefsCascadeAndLeave(t *testing.T) {
	s, r, _ := prefsServer(t)
	s.want(t, r, 200, "ana", "POST", "/api/channels", `{"type":"text","name":"temp"}`)
	temp := s.channelID(t, "temp")
	s.prefs(t, r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", temp), `{"muteEveryone":true}`)
	s.prefs(t, r, "bob", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", temp), `{"muteEveryone":true}`)
	s.want(t, r, 204, "ana", "DELETE", fmt.Sprintf("/api/channels/%d", temp), "")
	if n := s.count(t, `SELECT COUNT(*) FROM channel_prefs`); n != 0 {
		t.Fatalf("%d prefs survived channel delete", n)
	}
	group := s.newGroup(t, r, "ana", "2,3")
	s.prefs(t, r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", group.ID), `{"muteHere":true}`)
	s.want(t, r, 204, "ana", "DELETE", fmt.Sprintf("/api/channels/%d/members", group.ID), "")
	if n := s.count(t, `SELECT COUNT(*) FROM channel_prefs`); n != 0 {
		t.Fatalf("%d prefs survived leaving a group", n)
	}
	s.prefs(t, r, "ana", "PATCH", "/api/settings", `{"fontSize":18}`)
	s.prefs(t, r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", s.channelID(t, "general")), `{"muteHere":true}`)
	if _, err := s.db.Exec(`DELETE FROM users WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	if n := s.count(t, `SELECT (SELECT COUNT(*) FROM user_settings) + (SELECT COUNT(*) FROM channel_prefs)`); n != 0 {
		t.Fatalf("%d prefs survived user delete", n)
	}
}

func TestUnreadMentionsHonorMutes(t *testing.T) {
	s, r, general := prefsServer(t)
	s.setOnline(2)
	s.send(t, r, "ana", general, "@everyone one")
	s.send(t, r, "ana", general, "@here two")
	s.send(t, r, "ana", general, "@bob three @everyone")
	total := func() int {
		n := 0
		for _, u := range s.mentions(t, r, "bob", "").Unread {
			n += u.Count
		}
		return n
	}
	path := fmt.Sprintf("/api/channels/%d/prefs", general)
	for _, step := range []struct {
		body string
		want int
	}{
		{`{"muteHere":true}`, 2},
		{`{"muteEveryone":true}`, 1},
		{`{"muteHere":false}`, 2},
		{`{"muteEveryone":false}`, 3},
	} {
		s.prefs(t, r, "bob", "PATCH", path, step.body)
		if got := total(); got != step.want {
			t.Fatalf("after %s: %d unread mentions, want %d", step.body, got, step.want)
		}
	}
}

func TestUserScopedFanOut(t *testing.T) {
	s, r, general := prefsServer(t)
	laptop := testClient(s.hub, 1, "ana")
	phone := &client{hub: s.hub, userID: 1, username: "ana", send: make(chan []byte, 8)}
	s.hub.clients[1][phone] = true
	other := testClient(s.hub, 2, "bob")
	drain(laptop, phone, other)

	id := s.send(t, r, "bob", general, "hi")
	drain(laptop, phone, other)
	s.want(t, r, 204, "ana", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")
	for _, c := range []*client{laptop, phone} {
		got := ofType(events(t, c), "read_state")
		if len(got) != 1 || got[0].ChannelID != general || got[0].LastReadMessageID != id {
			t.Fatalf("read_state %+v", got)
		}
	}
	s.want(t, r, 204, "ana", "POST", fmt.Sprintf("/api/channels/%d/read", general), "")
	if got := events(t, laptop); len(got) != 0 {
		t.Fatalf("unchanged read state sent %+v", got)
	}
	if got := events(t, other); len(got) != 0 {
		t.Fatalf("bob got ana's read state %+v", got)
	}

	sent := s.send(t, r, "ana", general, "reply")
	got := ofType(events(t, phone), "read_state")
	if len(got) != 1 || got[0].LastReadMessageID != sent {
		t.Fatalf("posting did not advance read state: %+v", got)
	}
	if got := ofType(events(t, other), "read_state"); len(got) != 0 {
		t.Fatalf("bob got ana's read state %+v", got)
	}
	if ch := s.listed(t, r, "ana", general); ch.unreadCount() != 0 {
		t.Fatalf("ana unread %d", ch.unreadCount())
	}
	drain(laptop)

	s.prefs(t, r, "ana", "PATCH", "/api/settings", `{"ringSound":false}`)
	s.prefs(t, r, "ana", "PATCH", fmt.Sprintf("/api/channels/%d/prefs", general), `{"hidden":true}`)
	for _, c := range []*client{laptop, phone} {
		got := ofType(events(t, c), "settings")
		if len(got) != 2 || got[1].Prefs == nil || !got[1].Prefs.Channels[0].Hidden {
			t.Fatalf("settings events %+v", got)
		}
	}
	if got := events(t, other); len(got) != 0 {
		t.Fatalf("bob got ana's settings %+v", got)
	}
}

func TestThreadReplyKeepsChannelUnread(t *testing.T) {
	s, r, general := prefsServer(t)
	rows, err := s.db.Query(`SELECT username FROM users ORDER BY id LIMIT 2`)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for rows.Next() {
		var name string
		rows.Scan(&name)
		names = append(names, name)
	}
	rows.Close()
	root := s.send(t, r, names[1], general, "unseen root")
	cursor := func() int {
		return s.count(t, `SELECT COALESCE(MAX(last_read_message_id), 0) FROM read_state
			WHERE channel_id = ? AND user_id = (SELECT id FROM users WHERE username = ?)`, general, names[0])
	}
	s.sendThreadReply(t, r, names[0], general, root, "reply")
	if got := cursor(); got != 0 {
		t.Fatalf("thread reply moved the read cursor to %d", got)
	}
	sent := s.send(t, r, names[0], general, "top level")
	if got := cursor(); got != int(sent) {
		t.Fatalf("cursor = %d, want %d", got, sent)
	}
}
