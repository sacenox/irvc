package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
)

func testPNGBytes(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func emojiTestServer(t *testing.T, trusted string) (*Server, *gin.Engine) {
	t.Helper()
	t.Setenv("IRVC_TRUSTED_USERS", trusted)
	t.Setenv("IRVC_CUSTOM_EMOJIS", "true")
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	cfg.MediaDir = t.TempDir()
	cfg.EmojiDir = t.TempDir()
	db := OpenDB(filepath.Join(t.TempDir(), "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{cfg: cfg, db: db, hub: newHub(db), previews: newPreviewer(cfg.MediaDir, false)}
	for i, name := range []string{"ana", "bob"} {
		db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (?, ?, 'x', 0)`, i+1, name)
		db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`, name, i+1, int64(1)<<40)
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	authed := r.Group("/api", s.requireAuth)
	authed.GET("/emojis", s.handleEmojis)
	authed.GET("/emojis/file/:name", s.handleEmojiFile)
	authed.POST("/emojis", s.requireTrusted, s.handleCreateEmoji)
	authed.DELETE("/emojis/:name", s.requireTrusted, s.handleDeleteEmoji)
	authed.GET("/media/:name", s.handleMedia)
	authed.POST("/channels/:id/messages", s.handleSendMessage)
	authed.POST("/messages/:id/reactions", s.handleToggleReaction)
	return s, r
}

func uploadEmojiReq(t *testing.T, s *Server, r *gin.Engine, user, name, filename string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("name", name)
	part, err := mw.CreateFormFile("file", filename)
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := part.Write(data); err != nil {
		t.Fatalf("write file: %v", err)
	}
	_ = mw.Close()
	req := httptest.NewRequest(http.MethodPost, "/api/emojis", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign(user)})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestCustomEmojisAndExpandedReactions(t *testing.T) {
	s, r := emojiTestServer(t, "ana")
	pngData := testPNGBytes(t)

	if err := os.WriteFile(filepath.Join(s.cfg.EmojiDir, "parrot.png"), pngData, 0o644); err != nil {
		t.Fatalf("write pack emoji: %v", err)
	}

	w := uploadEmojiReq(t, s, r, "bob", "shipit", "shipit.png", pngData)
	if w.Code != http.StatusForbidden {
		t.Fatalf("untrusted user upload: got %d, want 403", w.Code)
	}

	w = uploadEmojiReq(t, s, r, "ana", "bad name!", "x.png", pngData)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("bad name upload: got %d, want 400", w.Code)
	}

	w = uploadEmojiReq(t, s, r, "ana", "evil", "evil.svg", []byte("<svg></svg>"))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("svg upload: got %d, want 400", w.Code)
	}

	w = uploadEmojiReq(t, s, r, "ana", "shipit", "shipit.png", pngData)
	if w.Code != http.StatusOK {
		t.Fatalf("valid upload: got %d %s", w.Code, w.Body.String())
	}
	var created CustomEmoji
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil || created.Name != "shipit" || created.Source != "upload" {
		t.Fatalf("unexpected upload response: %+v (%v)", created, err)
	}

	w = uploadEmojiReq(t, s, r, "ana", "shipit", "shipit.png", pngData)
	if w.Code != http.StatusConflict {
		t.Fatalf("duplicate upload: got %d, want 409", w.Code)
	}

	w = s.request(r, "bob", "GET", "/api/emojis", "")
	if w.Code != http.StatusOK {
		t.Fatalf("list emojis: %d %s", w.Code, w.Body.String())
	}
	var listResp struct {
		Enabled bool          `json:"enabled"`
		Emojis  []CustomEmoji `json:"emojis"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &listResp); err != nil || !listResp.Enabled || len(listResp.Emojis) != 2 {
		t.Fatalf("unexpected emoji list: %+v (%v)", listResp, err)
	}

	w = s.request(r, "bob", "GET", "/api/emojis/file/parrot.png", "")
	if w.Code != http.StatusOK || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("pack file serve: code=%d nosniff=%q", w.Code, w.Header().Get("X-Content-Type-Options"))
	}

	w = s.request(r, "bob", "GET", "/api/emojis/file/..%2Fsecret.png", "")
	if w.Code != http.StatusNotFound {
		t.Fatalf("traversal should 404, got %d", w.Code)
	}

	generalID := s.channelID(t, "general")
	w = s.request(r, "ana", "POST", fmt.Sprintf("/api/channels/%d/messages", generalID), `{"body":"hello :shipit:"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("send msg: %d %s", w.Code, w.Body.String())
	}
	var msg Message
	_ = json.Unmarshal(w.Body.Bytes(), &msg)

	for _, okReaction := range []string{"+1", "🔥", "👍", ":shipit:", ":parrot:"} {
		w = s.request(r, "bob", "POST", fmt.Sprintf("/api/messages/%d/reactions", msg.ID), fmt.Sprintf(`{"reaction":%q}`, okReaction))
		if w.Code != http.StatusOK {
			t.Fatalf("reaction %q failed: %d %s", okReaction, w.Code, w.Body.String())
		}
	}
	for _, badReaction := range []string{"", "hello", ":missing:", "a b", "<script>"} {
		w = s.request(r, "bob", "POST", fmt.Sprintf("/api/messages/%d/reactions", msg.ID), fmt.Sprintf(`{"reaction":%q}`, badReaction))
		if w.Code != http.StatusBadRequest {
			t.Fatalf("bad reaction %q should 400, got %d", badReaction, w.Code)
		}
	}

	w = s.request(r, "ana", "DELETE", "/api/emojis/shipit", "")
	if w.Code != http.StatusNoContent {
		t.Fatalf("delete emoji: %d %s", w.Code, w.Body.String())
	}

	s.cfg.CustomEmojis = false
	w = s.request(r, "bob", "GET", "/api/emojis", "")
	listResp = struct {
		Enabled bool          `json:"enabled"`
		Emojis  []CustomEmoji `json:"emojis"`
	}{}
	_ = json.Unmarshal(w.Body.Bytes(), &listResp)
	if listResp.Enabled || len(listResp.Emojis) != 0 {
		t.Fatalf("disabled custom emojis should return empty list: %+v", listResp)
	}
	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/messages/%d/reactions", msg.ID), `{"reaction":":parrot:"}`)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("custom reaction when disabled should 400, got %d", w.Code)
	}
	w = s.request(r, "bob", "POST", fmt.Sprintf("/api/messages/%d/reactions", msg.ID), `{"reaction":"🚀"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("unicode reaction when custom disabled should still 200, got %d", w.Code)
	}
}
