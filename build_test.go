package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestFrontendBuildHashAndPresence(t *testing.T) {
	dir := t.TempDir()
	index := filepath.Join(dir, "index.html")
	if err := os.WriteFile(index, []byte(`<script src="/assets/index-aaa.js"></script>`), 0o644); err != nil {
		t.Fatalf("write index v1: %v", err)
	}

	b := newFrontendBuild(index)
	v1 := b.ID()
	if len(v1) != 12 {
		t.Fatalf("expected 12-char hex build hash, got %q", v1)
	}
	if again := b.ID(); again != v1 {
		t.Fatalf("expected cached hash %q, got %q", v1, again)
	}

	future := time.Now().Add(2 * time.Second)
	if err := os.WriteFile(index, []byte(`<script src="/assets/index-bbb123.js"></script>`), 0o644); err != nil {
		t.Fatalf("write index v2: %v", err)
	}
	_ = os.Chtimes(index, future, future)

	v2 := b.ID()
	if v2 == "" || v2 == v1 {
		t.Fatalf("expected new build hash after index update, got %q (prev %q)", v2, v1)
	}

	db := OpenDB(filepath.Join(dir, "t.db"))
	defer db.Close()
	h := newHub(db)
	h.build = b
	c := &client{hub: h, userID: 1, username: "ana", send: make(chan []byte, 4)}
	h.register(c)
	defer h.unregister(c)

	var ev event
	if err := json.Unmarshal(<-c.send, &ev); err != nil || ev.Type != "presence" || ev.Build != v2 {
		t.Fatalf("expected presence with build %q, got %+v", v2, ev)
	}
}

func TestServeFrontendCacheHeaders(t *testing.T) {
	tmp := t.TempDir()
	origWD, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	if err := os.Chdir(tmp); err != nil {
		t.Fatalf("chdir: %v", err)
	}
	defer os.Chdir(origWD)

	assetsDir := filepath.Join("web", "dist", "assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatalf("mkdir assets: %v", err)
	}
	if err := os.WriteFile(filepath.Join("web", "dist", "index.html"), []byte("<!doctype html><title>irvc</title>"), 0o644); err != nil {
		t.Fatalf("write index: %v", err)
	}
	if err := os.WriteFile(filepath.Join(assetsDir, "app-123.js"), []byte("console.log(1)"), 0o644); err != nil {
		t.Fatalf("write asset: %v", err)
	}

	gin.SetMode(gin.TestMode)
	r := gin.New()
	serveFrontend(r)

	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("GET /: code=%d cache=%q", w.Code, w.Header().Get("Cache-Control"))
	}

	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/channels/general", nil))
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("SPA fallback: code=%d cache=%q", w.Code, w.Header().Get("Cache-Control"))
	}

	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/assets/app-123.js", nil))
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("GET /assets: code=%d cache=%q", w.Code, w.Header().Get("Cache-Control"))
	}
}
