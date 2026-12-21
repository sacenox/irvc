package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func mediaTestServer(t *testing.T, maxUpload int64) (*Server, *gin.Engine) {
	t.Helper()
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	cfg.MediaDir = t.TempDir()
	if maxUpload > 0 {
		cfg.MaxUpload = maxUpload
	}
	db := OpenDB(filepath.Join(t.TempDir(), "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{cfg: cfg, db: db, hub: newHub(db), previews: newPreviewer(cfg.MediaDir, false)}
	db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (1, 'ana', 'x', 0)`)
	db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('ana', 1, ?)`, int64(1)<<40)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	authed := r.Group("/api", s.requireAuth)
	authed.POST("/upload", s.handleUpload)
	authed.GET("/media/:name", s.handleMedia)
	return s, r
}

func uploadFileReq(t *testing.T, s *Server, r *gin.Engine, user, filename string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreateFormFile("file", filename)
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := part.Write(data); err != nil {
		t.Fatalf("write file: %v", err)
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("close multipart: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign(user)})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func testZipBytes(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	f, err := zw.Create("hello.txt")
	if err != nil {
		t.Fatalf("create zip entry: %v", err)
	}
	if _, err := f.Write([]byte("hello from zip\n")); err != nil {
		t.Fatalf("write zip entry: %v", err)
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buf.Bytes()
}

func TestUploadAndDownloadArbitraryFiles(t *testing.T) {
	s, r := mediaTestServer(t, 1<<20)
	zipData := testZipBytes(t)
	cases := []struct {
		name     string
		filename string
		data     []byte
		wantExt  string
	}{
		{"zip", "archive.zip", zipData, ".zip"},
		{"targz", "backup.tar.gz", []byte{0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00}, ".tar.gz"},
		{"txt", "notes.txt", []byte("plain text notes\n"), ".txt"},
		{"pdf", "report.pdf", []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n"), ".pdf"},
		{"html", "page.html", []byte("<!doctype html><html><body><script>alert(1)</script></body></html>"), ".html"},
		{"svg", "vector.svg", []byte(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>`), ".svg"},
		{"js", "script.js", []byte("alert(document.cookie);"), ".js"},
		{"noext", "Makefile", []byte("all:\n\techo hi\n"), ".bin"},
		{"dotfile", ".gitignore", []byte("*.tmp\n"), ".bin"},
		{"invalidext", "weird.ex$t!", []byte("payload"), ".bin"},
		{"traversal", "../../etc/notes.txt", []byte("safe"), ".txt"},
		{"empty", "empty.txt", []byte{}, ".txt"},
		{"spoofedpng", "evil.png", []byte("<html><script>alert(1)</script></html>"), ".bin"},
		{"spoofedmp4", "evil.mp4", []byte(`<svg onload="alert(1)"></svg>`), ".bin"},
		{"spoofedtarpng", "evil.tar.png", []byte("not a png"), ".bin"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := uploadFileReq(t, s, r, "ana", tc.filename, tc.data)
			if w.Code != http.StatusOK {
				t.Fatalf("upload %s: got %d %s", tc.filename, w.Code, w.Body.String())
			}
			var resp struct {
				URL string `json:"url"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
				t.Fatalf("decode response: %v", err)
			}
			if !strings.HasPrefix(resp.URL, "/api/media/") {
				t.Fatalf("unexpected url %q", resp.URL)
			}
			if !strings.HasSuffix(resp.URL, tc.wantExt) {
				t.Fatalf("url %q: want suffix %q", resp.URL, tc.wantExt)
			}

			req := httptest.NewRequest(http.MethodGet, resp.URL, nil)
			req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
			dl := httptest.NewRecorder()
			r.ServeHTTP(dl, req)
			if dl.Code != http.StatusOK {
				t.Fatalf("download %s: got %d", resp.URL, dl.Code)
			}
			if got := dl.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("nosniff header: got %q", got)
			}
			if got := dl.Header().Get("Content-Disposition"); got != "attachment" {
				t.Fatalf("content-disposition: got %q, want attachment", got)
			}
			if got := dl.Header().Get("Content-Type"); got != "application/octet-stream" {
				t.Fatalf("content-type: got %q, want application/octet-stream", got)
			}
			if !bytes.Equal(dl.Body.Bytes(), tc.data) {
				t.Fatalf("downloaded bytes mismatch: got %d bytes, want %d", dl.Body.Len(), len(tc.data))
			}
		})
	}
}

func TestUploadAndInlineMediaDisplay(t *testing.T) {
	s, r := mediaTestServer(t, 1<<20)
	pngData := testPNGBytes(t)
	mp4Data := []byte{
		0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p',
		'm', 'p', '4', '2', 0x00, 0x00, 0x00, 0x00,
		'm', 'p', '4', '2', 'i', 's', 'o', 'm',
	}
	webmData := []byte{
		0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81,
		0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81,
		0x04, 0x42, 0xf3, 0x81, 0x08, 0x42, 0x82, 0x84,
		'w', 'e', 'b', 'm',
	}

	cases := []struct {
		name     string
		filename string
		data     []byte
		wantExt  string
		wantCT   string
	}{
		{"png", "photo.png", pngData, ".png", "image/png"},
		{"mp4", "clip.mp4", mp4Data, ".mp4", "video/mp4"},
		{"webm", "clip.webm", webmData, ".webm", "video/webm"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := uploadFileReq(t, s, r, "ana", tc.filename, tc.data)
			if w.Code != http.StatusOK {
				t.Fatalf("upload %s: got %d %s", tc.filename, w.Code, w.Body.String())
			}
			var resp struct {
				URL string `json:"url"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if !strings.HasSuffix(resp.URL, tc.wantExt) {
				t.Fatalf("url %q: want suffix %q", resp.URL, tc.wantExt)
			}

			req := httptest.NewRequest(http.MethodGet, resp.URL, nil)
			req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
			dl := httptest.NewRecorder()
			r.ServeHTTP(dl, req)
			if dl.Code != http.StatusOK {
				t.Fatalf("get %s: got %d", resp.URL, dl.Code)
			}
			if got := dl.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("nosniff: got %q", got)
			}
			if got := dl.Header().Get("Content-Disposition"); got != "" {
				t.Fatalf("inline media should not set content-disposition, got %q", got)
			}
			if got := dl.Header().Get("Content-Type"); got != tc.wantCT {
				t.Fatalf("content-type: got %q, want %q", got, tc.wantCT)
			}
			if !bytes.Equal(dl.Body.Bytes(), tc.data) {
				t.Fatalf("body mismatch")
			}

			rangeReq := httptest.NewRequest(http.MethodGet, resp.URL, nil)
			rangeReq.Header.Set("Range", "bytes=0-7")
			rangeReq.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
			rangeResp := httptest.NewRecorder()
			r.ServeHTTP(rangeResp, rangeReq)
			if rangeResp.Code != http.StatusPartialContent || rangeResp.Body.Len() != 8 {
				t.Fatalf("range request: code=%d len=%d", rangeResp.Code, rangeResp.Body.Len())
			}
		})
	}
}

func TestDefaultMaxUpload(t *testing.T) {
	t.Setenv("IRVC_MAX_UPLOAD", "")
	cfg := LoadConfig()
	if cfg.MaxUpload != 64<<20 {
		t.Fatalf("default MaxUpload: got %d, want %d", cfg.MaxUpload, int64(64<<20))
	}
	t.Setenv("IRVC_MAX_UPLOAD", "52428800")
	cfg = LoadConfig()
	if cfg.MaxUpload != 52428800 {
		t.Fatalf("env MaxUpload: got %d, want 52428800", cfg.MaxUpload)
	}
}

func TestUploadMaxUploadEnforced(t *testing.T) {
	s, r := mediaTestServer(t, 1024)

	over := bytes.Repeat([]byte("a"), 1025)
	w := uploadFileReq(t, s, r, "ana", "big.zip", over)
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized upload: got %d %s, want 413", w.Code, w.Body.String())
	}
	var errResp struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &errResp); err != nil || errResp.Error != "file is larger than 1 KB" {
		t.Fatalf("oversized upload error: got %q (err=%v)", w.Body.String(), err)
	}
	entries, err := os.ReadDir(s.cfg.MediaDir)
	if err != nil {
		t.Fatalf("read media dir: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("oversized upload left %d files behind", len(entries))
	}

	exact := bytes.Repeat([]byte("b"), 1024)
	w = uploadFileReq(t, s, r, "ana", "exact.bin", exact)
	if w.Code != http.StatusOK {
		t.Fatalf("exact-limit upload: got %d %s, want 200", w.Code, w.Body.String())
	}
	var okResp struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &okResp); err != nil {
		t.Fatalf("decode exact upload: %v", err)
	}
	dlReq := httptest.NewRequest(http.MethodGet, okResp.URL, nil)
	dlReq.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
	dl := httptest.NewRecorder()
	r.ServeHTTP(dl, dlReq)
	if dl.Code != http.StatusOK || !bytes.Equal(dl.Body.Bytes(), exact) {
		t.Fatalf("exact download failed: code=%d len=%d", dl.Code, dl.Body.Len())
	}
}

func TestUploadSmallLimitAndTruncatedBody(t *testing.T) {
	s, r := mediaTestServer(t, 100)

	w := uploadFileReq(t, s, r, "ana", "too-big.txt", bytes.Repeat([]byte("x"), 101))
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("101-byte upload with 100-byte limit: got %d %s, want 413", w.Code, w.Body.String())
	}

	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("note", "ignored")
	part, err := mw.CreateFormFile("file", "ok.txt")
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	exact := bytes.Repeat([]byte("y"), 100)
	_, _ = part.Write(exact)
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
	okW := httptest.NewRecorder()
	r.ServeHTTP(okW, req)
	if okW.Code != http.StatusOK {
		t.Fatalf("100-byte upload with preceding field: got %d %s, want 200", okW.Code, okW.Body.String())
	}

	s2, r2 := mediaTestServer(t, 4096)
	var trunc bytes.Buffer
	tmw := multipart.NewWriter(&trunc)
	tpart, err := tmw.CreateFormFile("file", "cut.bin")
	if err != nil {
		t.Fatalf("create truncated form file: %v", err)
	}
	_, _ = tpart.Write(bytes.Repeat([]byte("z"), 1024))
	treq := httptest.NewRequest(http.MethodPost, "/api/upload", &trunc)
	treq.Header.Set("Content-Type", tmw.FormDataContentType())
	treq.AddCookie(&http.Cookie{Name: cookieName, Value: s2.sign("ana")})
	tw := httptest.NewRecorder()
	r2.ServeHTTP(tw, treq)
	if tw.Code != http.StatusBadRequest {
		t.Fatalf("truncated upload: got %d %s, want 400", tw.Code, tw.Body.String())
	}
	entries, err := os.ReadDir(s2.cfg.MediaDir)
	if err != nil {
		t.Fatalf("read media dir: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("truncated upload left %d files behind", len(entries))
	}
}

func TestHandleMediaRejectsInvalidAndSpoofedFilesOnDisk(t *testing.T) {
	s, r := mediaTestServer(t, 1<<20)

	for _, bad := range []string{"bad..txt", ".hidden", "noext", "a.b.c.d", "x.png%20"} {
		req := httptest.NewRequest(http.MethodGet, "/api/media/"+bad, nil)
		req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusNotFound {
			t.Fatalf("invalid media name %q: got %d, want 404", bad, w.Code)
		}
	}

	if err := os.WriteFile(filepath.Join(s.cfg.MediaDir, "spoofed.png"), []byte("<script>alert(1)</script>"), 0o644); err != nil {
		t.Fatalf("write spoofed file: %v", err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/media/spoofed.png", nil)
	req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("get spoofed.png: got %d", w.Code)
	}
	if got := w.Header().Get("Content-Disposition"); got != "attachment" {
		t.Fatalf("spoofed png must download as attachment, got %q", got)
	}
	if got := w.Header().Get("Content-Type"); got != "application/octet-stream" {
		t.Fatalf("spoofed png content-type: got %q", got)
	}
	if got := w.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("spoofed png nosniff: got %q", got)
	}
}

func TestBotUploadAndDownloadFile(t *testing.T) {
	s, r := mediaTestServer(t, 1<<20)
	tok, err := createBotToken(s.db, "uploader")
	if err != nil {
		t.Fatalf("createBotToken: %v", err)
	}
	zipData := testZipBytes(t)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreateFormFile("file", "release.zip")
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := part.Write(zipData); err != nil {
		t.Fatalf("write zip: %v", err)
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("close multipart: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+tok)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("bot upload: got %d %s", w.Code, w.Body.String())
	}
	var resp struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !strings.HasSuffix(resp.URL, ".zip") {
		t.Fatalf("bot upload url %q: want .zip suffix", resp.URL)
	}
	dlReq := httptest.NewRequest(http.MethodGet, resp.URL, nil)
	dlReq.Header.Set("Authorization", "Bearer "+tok)
	dl := httptest.NewRecorder()
	r.ServeHTTP(dl, dlReq)
	if dl.Code != http.StatusOK || dl.Header().Get("Content-Disposition") != "attachment" || !bytes.Equal(dl.Body.Bytes(), zipData) {
		t.Fatalf("bot download failed: code=%d cd=%q len=%d", dl.Code, dl.Header().Get("Content-Disposition"), dl.Body.Len())
	}
}
