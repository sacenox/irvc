package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestRefreshPreviewBroadcasts(t *testing.T) {
	page := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte(`<head><meta property="og:title" content="Hi"></head>`))
	}))
	defer page.Close()

	dir := t.TempDir()
	db := OpenDB(filepath.Join(dir, "t.db"))
	s := &Server{db: db, hub: newHub(db), previews: newPreviewer(dir, true)}
	db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (1, 'a', 'x', 0)`)
	var ch int64
	db.QueryRow(`SELECT id FROM channels WHERE type = 'text' LIMIT 1`).Scan(&ch)
	res, _ := db.Exec(`INSERT INTO messages (channel_id, user_id, body, created_at) VALUES (?, 1, ?, 0)`, ch, "see "+page.URL)
	id, _ := res.LastInsertId()
	viewer := testClient(s.hub, 1, "a")

	s.refreshPreview(id)

	select {
	case data := <-viewer.send:
		if ev := string(data); !strings.Contains(ev, `"message_edit"`) || !strings.Contains(ev, `"kind":"card"`) {
			t.Fatalf("unexpected event %s", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("no event broadcast for the new card")
	}
}

func TestRemovePreview(t *testing.T) {
	hits := 0
	page := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte(`<head><meta property="og:title" content="Hi"></head>`))
	}))
	defer page.Close()

	dir := t.TempDir()
	db := OpenDB(filepath.Join(dir, "t.db"))
	s := &Server{cfg: &Config{MediaDir: dir}, db: db, hub: newHub(db), previews: newPreviewer(dir, true)}
	db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (1, 'a', 'x', 0), (2, 'b', 'x', 0)`)
	var ch int64
	db.QueryRow(`SELECT id FROM channels WHERE type = 'text' LIMIT 1`).Scan(&ch)
	res, _ := db.Exec(`INSERT INTO messages (channel_id, user_id, body, created_at) VALUES (?, 1, ?, 0)`, ch, "see "+page.URL)
	id, _ := res.LastInsertId()

	s.refreshPreview(id)
	if p := s.messagePreview(id); p == nil || p.Kind != kindCard {
		t.Fatalf("expected a card, got %+v", p)
	}

	thumb := "thumb.png"
	os.WriteFile(filepath.Join(dir, thumb), []byte("x"), 0o644)
	db.Exec(`UPDATE messages SET preview = ? WHERE id = ?`, `{"url":"`+page.URL+`","kind":"card","title":"Hi","image":"/api/media/`+thumb+`"}`, id)

	if _, err := s.removePreview(id, 2); err == nil {
		t.Fatal("another user must not be able to remove the card")
	}
	if _, err := s.removePreview(id, 1); err != nil {
		t.Fatal(err)
	}
	if p := s.messagePreview(id); p == nil || p.Kind != kindNone || p.URL != page.URL {
		t.Fatalf("removed card should be remembered as none, got %+v", p)
	}
	if _, err := os.Stat(filepath.Join(dir, thumb)); err == nil {
		t.Fatal("cached thumbnail should be deleted")
	}

	before := hits
	s.refreshPreview(id)
	if hits != before || s.messagePreview(id).Kind != kindNone {
		t.Fatal("the removed link must not be fetched or restored")
	}
}

func TestBackfillPreviews(t *testing.T) {
	var hits atomic.Int32
	page := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte(`<head><meta property="og:title" content="Backfilled"></head>`))
	}))
	defer page.Close()

	dir := t.TempDir()
	db := OpenDB(filepath.Join(dir, "t.db"))
	s := &Server{db: db, hub: newHub(db), previews: newPreviewer(dir, true)}
	db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (1, 'a', 'x', 0)`)
	var ch int64
	db.QueryRow(`SELECT id FROM channels WHERE type = 'text' LIMIT 1`).Scan(&ch)

	res, _ := db.Exec(`INSERT INTO messages (channel_id, user_id, body, created_at) VALUES (?, 1, ?, 0)`, ch, "old "+page.URL)
	missingID, _ := res.LastInsertId()
	res, _ = db.Exec(
		`INSERT INTO messages (channel_id, user_id, body, created_at, preview) VALUES (?, 1, ?, 0, ?)`,
		ch, "removed "+page.URL, `{"url":"`+page.URL+`","kind":"none"}`,
	)
	removedID, _ := res.LastInsertId()
	res, _ = db.Exec(`INSERT INTO messages (channel_id, user_id, body, created_at) VALUES (?, 1, 'no link here', 0)`, ch)
	plainID, _ := res.LastInsertId()

	viewer := testClient(s.hub, 1, "a")

	batch := []Message{
		{ID: missingID, ChannelID: ch, Body: "old " + page.URL},
		{ID: removedID, ChannelID: ch, Body: "removed " + page.URL, Preview: &Preview{URL: page.URL, Kind: kindNone}},
		{ID: plainID, ChannelID: ch, Body: "no link here"},
	}
	s.backfillPreviews(batch)
	s.backfillPreviews(batch)

	select {
	case data := <-viewer.send:
		if ev := string(data); !strings.Contains(ev, `"message_edit"`) || !strings.Contains(ev, `"Backfilled"`) {
			t.Fatalf("unexpected event %s", ev)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("expected backfill broadcast")
	}

	if got := hits.Load(); got != 1 {
		t.Fatalf("expected exactly 1 backfill fetch, got %d", got)
	}
	if p := s.messagePreview(missingID); p == nil || p.Kind != kindCard || p.Title != "Backfilled" {
		t.Fatalf("expected backfilled card, got %+v", p)
	}
	if p := s.messagePreview(removedID); p == nil || p.Kind != kindNone {
		t.Fatalf("removed preview must stay none, got %+v", p)
	}
}

func TestBackfillRecoversFailedVideoNoneAndRespectsRemoved(t *testing.T) {
	var hits atomic.Int32
	oembed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"title":"Recovered Video","author_name":"Creator","provider_name":"YouTube","width":200,"height":113}`))
	}))
	defer oembed.Close()

	dir := t.TempDir()
	db := OpenDB(filepath.Join(dir, "t.db"))
	p := newPreviewer(dir, true)
	p.ytOEmbedURL = oembed.URL
	p.ytThumbBase = ""
	s := &Server{cfg: &Config{MediaDir: dir}, db: db, hub: newHub(db), previews: p}
	db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (1, 'a', 'x', 0)`)
	var ch int64
	db.QueryRow(`SELECT id FROM channels WHERE type = 'text' LIMIT 1`).Scan(&ch)

	ytURL := "https://www.youtube.com/watch?v=jNQXAC9IVRw"
	res, _ := db.Exec(
		`INSERT INTO messages (channel_id, user_id, body, created_at, preview) VALUES (?, 1, ?, 0, ?)`,
		ch, ytURL, `{"url":"`+ytURL+`","kind":"none"}`,
	)
	failedID, _ := res.LastInsertId()

	res, _ = db.Exec(
		`INSERT INTO messages (channel_id, user_id, body, created_at, preview) VALUES (?, 1, ?, 0, ?)`,
		ch, ytURL, `{"url":"`+ytURL+`","kind":"none","removed":true}`,
	)
	removedID, _ := res.LastInsertId()

	viewer := testClient(s.hub, 1, "a")
	batch := []Message{
		{ID: failedID, ChannelID: ch, Body: ytURL, Preview: &Preview{URL: ytURL, Kind: kindNone}},
		{ID: removedID, ChannelID: ch, Body: ytURL, Preview: &Preview{URL: ytURL, Kind: kindNone, Removed: true}},
	}
	s.backfillPreviews(batch)

	select {
	case data := <-viewer.send:
		if ev := string(data); !strings.Contains(ev, `"Recovered Video"`) || !strings.Contains(ev, `"https://www.youtube-nocookie.com/embed/jNQXAC9IVRw"`) {
			t.Fatalf("unexpected recovery broadcast: %s", ev)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("expected broadcast for recovered youtube preview")
	}

	if got := hits.Load(); got != 1 {
		t.Fatalf("expected exactly 1 oembed fetch (removed preview must not be retried), got %d", got)
	}
	if rec := s.messagePreview(failedID); rec == nil || rec.Kind != kindCard || rec.Title != "Recovered Video" || rec.Video == nil {
		t.Fatalf("expected recovered card, got %+v", rec)
	}
	if rem := s.messagePreview(removedID); rem == nil || rem.Kind != kindNone || !rem.Removed {
		t.Fatalf("user-removed video preview must stay removed, got %+v", rem)
	}
}
