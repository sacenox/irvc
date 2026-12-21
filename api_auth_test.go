package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

func apiAuthTestServer(t *testing.T) (*Server, *gin.Engine) {
	t.Helper()
	t.Setenv("IRVC_TRUSTED_USERS", "ana")
	dir := t.TempDir()
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	cfg.MediaDir = dir
	db := OpenDB(filepath.Join(dir, "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{cfg: cfg, db: db, hub: newHub(db), previews: newPreviewer(dir, false)}
	now := time.Now().Unix()
	s.db.Exec(
		`INSERT INTO users (id, username, pass_hash, created_at, last_login_at, inactive) VALUES (1, 'ana', ?, ?, ?, 0)`,
		hashPassword("password123"), now, now,
	)
	s.db.Exec(`INSERT INTO invites (token, created_by, expires_at) VALUES ('inv-bearer', 1, ?)`, time.Now().Add(inviteTTL).Unix())
	gin.SetMode(gin.TestMode)
	r := gin.New()
	s.mountAPI(r)
	return s, r
}

func assertCORSAndVersionHeaders(t *testing.T, h http.Header) {
	t.Helper()
	if got := h.Get("X-IRVC-API-Version"); got != "1" {
		t.Fatalf("X-IRVC-API-Version: want 1, got %q", got)
	}
	if got := h.Get("Access-Control-Allow-Origin"); got != "*" {
		t.Fatalf("Access-Control-Allow-Origin: want *, got %q", got)
	}
	if got := h.Get("Access-Control-Allow-Methods"); got != "GET, POST, PUT, PATCH, DELETE, OPTIONS" {
		t.Fatalf("Access-Control-Allow-Methods: unexpected %q", got)
	}
	if got := h.Get("Access-Control-Allow-Headers"); got != "Authorization, Content-Type, X-IRVC-Auth" {
		t.Fatalf("Access-Control-Allow-Headers: unexpected %q", got)
	}
	if got := h.Get("Access-Control-Expose-Headers"); got != "X-IRVC-API-Version" {
		t.Fatalf("Access-Control-Expose-Headers: unexpected %q", got)
	}
	if got := h.Get("Access-Control-Max-Age"); got != "86400" {
		t.Fatalf("Access-Control-Max-Age: want 86400, got %q", got)
	}
	if got := h.Get("Access-Control-Allow-Credentials"); got != "" {
		t.Fatalf("Access-Control-Allow-Credentials must not be set, got %q", got)
	}
}

func TestAPIInfoVersioningAndCORS(t *testing.T) {
	_, r := apiAuthTestServer(t)

	for _, path := range []string{"/api/v1/info", "/api/info"} {
		req := httptest.NewRequest("GET", path, nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s: want 200, got %d %s", path, w.Code, w.Body.String())
		}
		assertCORSAndVersionHeaders(t, w.Header())
		var body struct {
			APIVersion int   `json:"apiVersion"`
			MaxUpload  int64 `json:"maxUpload"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.APIVersion != 1 || body.MaxUpload != defaultMaxUpload {
			t.Fatalf("GET %s body: %s (err=%v)", path, w.Body.String(), err)
		}
	}

	for _, path := range []string{"/api/v1/info", "/api/v1/login", "/api/v1/me", "/api/me", "/api/v1/channels/1/messages"} {
		req := httptest.NewRequest("OPTIONS", path, nil)
		req.Header.Set("Origin", "irvc-app://app")
		req.Header.Set("Access-Control-Request-Method", "POST")
		req.Header.Set("Access-Control-Request-Headers", "Authorization, Content-Type, X-IRVC-Auth")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusNoContent {
			t.Fatalf("OPTIONS %s: want 204, got %d %s", path, w.Code, w.Body.String())
		}
		assertCORSAndVersionHeaders(t, w.Header())
	}
}

func TestHumanBearerAuthFlow(t *testing.T) {
	s, r := apiAuthTestServer(t)

	req := httptest.NewRequest("POST", "/api/v1/claim", strings.NewReader(`{"token":"inv-bearer","username":"bob","password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-IRVC-Auth", "bearer")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("bearer claim: want 200, got %d %s", w.Code, w.Body.String())
	}
	assertCORSAndVersionHeaders(t, w.Header())
	if len(w.Result().Cookies()) != 0 {
		t.Fatalf("bearer claim must not set cookies: %+v", w.Result().Cookies())
	}
	var claimResp authResponse
	if err := json.Unmarshal(w.Body.Bytes(), &claimResp); err != nil {
		t.Fatalf("decode claim resp: %v", err)
	}
	if claimResp.Username != "bob" || !strings.HasPrefix(claimResp.Token, sessionTokenPrefix) {
		t.Fatalf("unexpected claim resp: %+v", claimResp)
	}

	req = httptest.NewRequest("GET", "/api/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+claimResp.Token)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"username":"bob"`) {
		t.Fatalf("bearer claim /api/v1/me: %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("POST", "/api/v1/login", strings.NewReader(`{"username":"ana","password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-IRVC-Auth", "Bearer")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("bearer login: want 200, got %d %s", w.Code, w.Body.String())
	}
	if len(w.Result().Cookies()) != 0 {
		t.Fatalf("bearer login must not set cookies: %+v", w.Result().Cookies())
	}
	var loginResp authResponse
	if err := json.Unmarshal(w.Body.Bytes(), &loginResp); err != nil {
		t.Fatalf("decode login resp: %v", err)
	}
	if loginResp.Username != "ana" || !loginResp.Trusted || !strings.HasPrefix(loginResp.Token, sessionTokenPrefix) {
		t.Fatalf("unexpected login resp: %+v", loginResp)
	}

	req = httptest.NewRequest("POST", "/api/v1/login", strings.NewReader(`{"username":"ana","password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("cookie login: want 200, got %d %s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), `"token"`) {
		t.Fatalf("cookie login must not return token field: %s", w.Body.String())
	}
	var sessionCookie *http.Cookie
	for _, ck := range w.Result().Cookies() {
		if ck.Name == cookieName {
			sessionCookie = ck
		}
	}
	if sessionCookie == nil {
		t.Fatal("cookie login did not set irvc_session cookie")
	}

	mediaPath := filepath.Join(s.cfg.MediaDir, "sample.txt")
	if err := os.WriteFile(mediaPath, []byte("hello bearer media"), 0o644); err != nil {
		t.Fatalf("write media: %v", err)
	}
	req = httptest.NewRequest("GET", "/api/v1/media/sample.txt", nil)
	req.Header.Set("Authorization", "Bearer "+loginResp.Token)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Body.String() != "hello bearer media" {
		t.Fatalf("bearer media: %d %q", w.Code, w.Body.String())
	}
	assertCORSAndVersionHeaders(t, w.Header())

	req = httptest.NewRequest("GET", "/api/media/sample.txt", nil)
	req.Header.Set("Authorization", "Bearer "+loginResp.Token)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Body.String() != "hello bearer media" {
		t.Fatalf("unversioned bearer media: %d %q", w.Code, w.Body.String())
	}
	assertCORSAndVersionHeaders(t, w.Header())

	req = httptest.NewRequest("POST", "/api/v1/logout", nil)
	req.Header.Set("Authorization", "Bearer "+loginResp.Token)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("bearer logout: want 204, got %d", w.Code)
	}
	if len(w.Result().Cookies()) != 0 {
		t.Fatalf("bearer logout must not set cookies: %+v", w.Result().Cookies())
	}

	req = httptest.NewRequest("GET", "/api/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+loginResp.Token)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("revoked bearer /api/v1/me: want 401, got %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("GET", "/api/v1/me", nil)
	req.AddCookie(sessionCookie)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("independent cookie session should remain valid after bearer logout: %d %s", w.Code, w.Body.String())
	}
}

func TestHumanBearerWebSocketOriginAndInactiveAndBotNoCollision(t *testing.T) {
	s, r := apiAuthTestServer(t)

	signedAna, err := s.createSession(1)
	if err != nil {
		t.Fatalf("createSession: %v", err)
	}
	bearerTok := sessionTokenPrefix + signedAna

	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/ws"

	conn, resp, err := websocket.DefaultDialer.Dial(wsURL, http.Header{
		"Authorization": []string{"Bearer " + bearerTok},
		"Origin":        []string{"irvc-app://app"},
	})
	if err != nil {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		t.Fatalf("bearer cross-origin ws dial failed (status=%d): %v", status, err)
	}
	var ev event
	if err := conn.ReadJSON(&ev); err != nil || ev.Type != "presence" {
		t.Fatalf("bearer ws presence: ev=%+v err=%v", ev, err)
	}
	conn.Close()

	_, resp, err = websocket.DefaultDialer.Dial(wsURL, http.Header{
		"Cookie": []string{cookieName + "=" + signedAna},
		"Origin": []string{"irvc-app://app"},
	})
	if err == nil {
		t.Fatal("cookie cross-origin ws dial should have been rejected")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		t.Fatalf("cookie cross-origin ws: want 403, got %d (err=%v)", status, err)
	}

	s.db.Exec(`UPDATE users SET inactive = 1 WHERE id = 1`)
	req := httptest.NewRequest("GET", "/api/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+bearerTok)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("inactive user bearer /api/v1/me: want 401, got %d %s", w.Code, w.Body.String())
	}

	botTok, err := createBotToken(s.db, "helperbot")
	if err != nil {
		t.Fatalf("createBotToken: %v", err)
	}
	if !strings.HasPrefix(botTok, botTokenPrefix) || strings.HasPrefix(botTok, sessionTokenPrefix) {
		t.Fatalf("unexpected bot token prefix: %q", botTok)
	}
	req = httptest.NewRequest("GET", "/api/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+botTok)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"username":"helperbot"`) {
		t.Fatalf("bot bearer /api/v1/me: %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("GET", "/api/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+sessionTokenPrefix+"tampered.sig")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("invalid human bearer token: want 401, got %d %s", w.Code, w.Body.String())
	}
}
