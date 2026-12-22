package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func recoveryTestServer(t *testing.T, withEmail bool) (*Server, *gin.Engine, *[]resendEmailRequest, *sync.Mutex) {
	t.Helper()
	t.Setenv("IRVC_RESEND_API_KEY", "")
	t.Setenv("IRVC_EMAIL_FROM", "")
	dir := t.TempDir()
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	cfg.MediaDir = dir

	var mu sync.Mutex
	var sent []resendEmailRequest
	var m *mailer
	if withEmail {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var req resendEmailRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			mu.Lock()
			sent = append(sent, req)
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"id":"em_recovery"}`))
		}))
		t.Cleanup(srv.Close)
		cfg.ResendAPIKey = "re_test"
		cfg.EmailFrom = "irvc <noreply@mail.example.com>"
		m = newMailer(cfg.ResendAPIKey, cfg.EmailFrom)
		m.baseURL = srv.URL
	}

	db := OpenDB(filepath.Join(dir, "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{
		cfg:             cfg,
		db:              db,
		hub:             newHub(db),
		previews:        newPreviewer(dir, false),
		mailer:          m,
		recoveryLimiter: newRateLimiter(100, time.Minute),
	}
	now := time.Now().Unix()
	s.db.Exec(
		`INSERT INTO users (id, username, pass_hash, created_at, last_login_at, inactive) VALUES (1, 'ana', ?, ?, ?, 0)`,
		hashPassword("password123"), now, now,
	)
	s.db.Exec(
		`INSERT INTO users (id, username, pass_hash, created_at, last_login_at, inactive) VALUES (2, 'bob', ?, ?, ?, 0)`,
		hashPassword("bobpass123"), now, now,
	)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	s.mountAPI(r)
	return s, r, &sent, &mu
}

func waitFor(t *testing.T, what string, done func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !done() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func loginCookie(t *testing.T, r *gin.Engine, username, password string) *http.Cookie {
	t.Helper()
	body, _ := json.Marshal(loginRequest{Username: username, Password: password})
	req := httptest.NewRequest("POST", "/api/v1/login", strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("login %s failed: %d %s", username, w.Code, w.Body.String())
	}
	for _, ck := range w.Result().Cookies() {
		if ck.Name == cookieName {
			return ck
		}
	}
	t.Fatalf("login %s did not return session cookie", username)
	return nil
}

func TestInfoEmailEnabledFlag(t *testing.T) {
	_, rOff, _, _ := recoveryTestServer(t, false)
	for _, path := range []string{"/api/info", "/api/v1/info"} {
		req := httptest.NewRequest("GET", path, nil)
		w := httptest.NewRecorder()
		rOff.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s: %d %s", path, w.Code, w.Body.String())
		}
		var info struct {
			APIVersion   int  `json:"apiVersion"`
			EmailEnabled bool `json:"emailEnabled"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil || info.APIVersion != 1 || info.EmailEnabled {
			t.Fatalf("GET %s disabled: %s (err=%v)", path, w.Body.String(), err)
		}
	}

	_, rOn, _, _ := recoveryTestServer(t, true)
	req := httptest.NewRequest("GET", "/api/v1/info", nil)
	w := httptest.NewRecorder()
	rOn.ServeHTTP(w, req)
	var info struct {
		EmailEnabled bool `json:"emailEnabled"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil || !info.EmailEnabled {
		t.Fatalf("GET /api/v1/info enabled: %s (err=%v)", w.Body.String(), err)
	}
}

func TestRecoveryCodeFlowWithEmailDisabled(t *testing.T) {
	s, r, _, _ := recoveryTestServer(t, false)
	ck := loginCookie(t, r, "ana", "password123")

	signedBearer, err := s.createSession(1)
	if err != nil {
		t.Fatalf("createSession: %v", err)
	}
	oldBearer := sessionTokenPrefix + signedBearer

	req := httptest.NewRequest("GET", "/api/v1/me/recovery", nil)
	req.AddCookie(ck)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("GET /me/recovery: %d %s", w.Code, w.Body.String())
	}
	var st recoverySettingsResponse
	if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil {
		t.Fatalf("decode recovery settings: %v", err)
	}
	if st.HasRecoveryCode || st.EmailEnabled || st.Email != "" {
		t.Fatalf("unexpected initial recovery state: %+v", st)
	}

	req = httptest.NewRequest("PUT", "/api/v1/me/recovery/email", strings.NewReader(`{"email":"ana@example.com","password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(ck)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("PUT /me/recovery/email when disabled: want 503, got %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("POST", "/api/v1/recover/email/request", strings.NewReader(`{"identifier":"ana"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("POST /recover/email/request when disabled: want 503, got %d", w.Code)
	}

	req = httptest.NewRequest("POST", "/api/v1/recover/email/confirm", strings.NewReader(`{"code":"ABCDE-FGHIJ","password":"newpassword1"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("POST /recover/email/confirm when disabled: want 503, got %d", w.Code)
	}

	req = httptest.NewRequest("POST", "/api/v1/me/recovery/code", strings.NewReader(`{"password":"wrongpassword"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(ck)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("rotate with wrong password: want 401, got %d", w.Code)
	}

	req = httptest.NewRequest("POST", "/api/v1/me/recovery/code", strings.NewReader(`{"password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(ck)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("rotate recovery code: %d %s", w.Code, w.Body.String())
	}
	var genResp struct {
		Code      string `json:"code"`
		CreatedAt int64  `json:"createdAt"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &genResp); err != nil || len(genResp.Code) != 23 || genResp.CreatedAt == 0 {
		t.Fatalf("unexpected generated code resp: %s (err=%v)", w.Body.String(), err)
	}

	var storedHash string
	if err := s.db.QueryRow(`SELECT recovery_code_hash FROM users WHERE id = 1`).Scan(&storedHash); err != nil {
		t.Fatalf("query stored hash: %v", err)
	}
	if storedHash == "" || storedHash == genResp.Code || strings.Contains(storedHash, strings.ReplaceAll(genResp.Code, "-", "")) {
		t.Fatalf("recovery code must be stored hashed, got %q", storedHash)
	}

	s.db.Exec(`UPDATE users SET inactive = 1 WHERE id = 1`)

	req = httptest.NewRequest("POST", "/api/v1/recover/code", strings.NewReader(`{"username":"ana","code":"WRONG-WRONG-WRONG-WRONG","password":"newpassword1"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("recover with wrong code: want 401, got %d", w.Code)
	}

	lowerNoDash := strings.ToLower(strings.ReplaceAll(genResp.Code, "-", ""))
	recoverBody, _ := json.Marshal(recoverWithCodeRequest{
		Username: "ana",
		Code:     lowerNoDash,
		Password: "newpassword1",
	})
	req = httptest.NewRequest("POST", "/api/v1/recover/code", strings.NewReader(string(recoverBody)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-IRVC-Auth", "bearer")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("recover with code (bearer): %d %s", w.Code, w.Body.String())
	}
	var authResp authResponse
	if err := json.Unmarshal(w.Body.Bytes(), &authResp); err != nil || authResp.Username != "ana" || !strings.HasPrefix(authResp.Token, sessionTokenPrefix) {
		t.Fatalf("unexpected recover bearer resp: %s", w.Body.String())
	}

	req = httptest.NewRequest("GET", "/api/v1/me", nil)
	req.AddCookie(ck)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("old cookie session must be invalidated after recovery, got %d", w.Code)
	}

	req = httptest.NewRequest("GET", "/api/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+oldBearer)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("old bearer session must be invalidated after recovery, got %d", w.Code)
	}

	req = httptest.NewRequest("GET", "/api/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+authResp.Token)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("new bearer session from recovery should work, got %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("POST", "/api/v1/recover/code", strings.NewReader(string(recoverBody)))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("reusing consumed recovery code: want 401, got %d", w.Code)
	}

	req = httptest.NewRequest("POST", "/api/v1/login", strings.NewReader(`{"username":"ana","password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("old password must fail after recovery, got %d", w.Code)
	}

	_ = loginCookie(t, r, "ana", "newpassword1")
}

func TestEmailRecoveryFlow(t *testing.T) {
	s, r, sent, mu := recoveryTestServer(t, true)
	anaCookie := loginCookie(t, r, "ana", "password123")
	bobCookie := loginCookie(t, r, "bob", "bobpass123")

	req := httptest.NewRequest("PUT", "/api/v1/me/recovery/email", strings.NewReader(`{"email":"bad-email","password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(anaCookie)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("invalid email: want 400, got %d", w.Code)
	}

	req = httptest.NewRequest("PUT", "/api/v1/me/recovery/email", strings.NewReader(`{"email":"Ana@Example.COM","password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(anaCookie)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"email":"ana@example.com"`) {
		t.Fatalf("set recovery email: %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("PUT", "/api/v1/me/recovery/email", strings.NewReader(`{"email":"ana@example.com","password":"bobpass123"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(bobCookie)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusConflict {
		t.Fatalf("duplicate recovery email: want 409, got %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("POST", "/api/v1/me/recovery/code", strings.NewReader(`{"password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(anaCookie)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("create static recovery code: %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("POST", "/api/v1/recover/email/request", strings.NewReader(`{"identifier":"nobody@example.com"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("unknown identifier should return 200, got %d", w.Code)
	}
	mu.Lock()
	if len(*sent) != 0 {
		t.Fatalf("unknown identifier must not send email, sent %d", len(*sent))
	}
	mu.Unlock()

	req = httptest.NewRequest("POST", "/api/v1/recover/email/request", strings.NewReader(`{"identifier":"ANA@example.com"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("valid email recovery request: %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest("POST", "/api/v1/recover/email/request", strings.NewReader(`{"identifier":"ana"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("cooldown recovery request: %d %s", w.Code, w.Body.String())
	}

	waitFor(t, "recovery email", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(*sent) > 0
	})
	time.Sleep(50 * time.Millisecond)
	mu.Lock()
	if len(*sent) != 1 {
		t.Fatalf("expected exactly 1 email sent (cooldown enforced), got %d", len(*sent))
	}
	emailReq := (*sent)[0]
	mu.Unlock()

	if len(emailReq.To) != 1 || emailReq.To[0] != "ana@example.com" {
		t.Fatalf("unexpected recipient: %+v", emailReq.To)
	}
	codeRe := regexp.MustCompile(`Recovery code: ([A-Z2-9]{5}-[A-Z2-9]{5})`)
	matches := codeRe.FindStringSubmatch(emailReq.Text)
	if len(matches) != 2 {
		t.Fatalf("recovery code not found in email text: %q", emailReq.Text)
	}
	emailedCode := matches[1]

	var tokenCount int
	s.db.QueryRow(`SELECT COUNT(*) FROM recovery_tokens WHERE token_hash = ?`, emailedCode).Scan(&tokenCount)
	if tokenCount != 0 {
		t.Fatal("emailed recovery code must not be stored in plaintext")
	}

	s.db.Exec(`UPDATE users SET inactive = 1 WHERE id = 1`)

	confirmBody, _ := json.Marshal(recoverEmailConfirmRequest{
		Code:     strings.ToLower(strings.ReplaceAll(emailedCode, "-", "")),
		Password: "emailreset99",
	})
	req = httptest.NewRequest("POST", "/api/v1/recover/email/confirm", strings.NewReader(string(confirmBody)))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"username":"ana"`) {
		t.Fatalf("confirm email recovery: %d %s", w.Code, w.Body.String())
	}
	var newCookie *http.Cookie
	for _, ck := range w.Result().Cookies() {
		if ck.Name == cookieName {
			newCookie = ck
		}
	}
	if newCookie == nil {
		t.Fatal("email recovery confirm must set session cookie")
	}

	req = httptest.NewRequest("GET", "/api/v1/me", nil)
	req.AddCookie(anaCookie)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("old session must be revoked after email recovery, got %d", w.Code)
	}

	req = httptest.NewRequest("POST", "/api/v1/recover/email/confirm", strings.NewReader(string(confirmBody)))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("reusing email recovery code: want 401, got %d", w.Code)
	}

	req = httptest.NewRequest("GET", "/api/v1/me/recovery", nil)
	req.AddCookie(newCookie)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var st recoverySettingsResponse
	if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil || st.HasRecoveryCode || st.Email != "ana@example.com" {
		t.Fatalf("email recovery must drop the recovery code and keep the email: %s", w.Body.String())
	}

	req = httptest.NewRequest("PUT", "/api/v1/me/recovery/email", strings.NewReader(`{"email":"","password":"emailreset99"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(newCookie)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"email":""`) {
		t.Fatalf("clear recovery email: %d %s", w.Code, w.Body.String())
	}
}

func TestEmailRecoveryExpiryBotsAndRateLimit(t *testing.T) {
	s, r, _, _ := recoveryTestServer(t, true)

	expiredCode := generateRecoveryCode(2, 5)
	s.db.Exec(
		`INSERT INTO recovery_tokens (token_hash, user_id, expires_at, created_at) VALUES (?, 1, ?, ?)`,
		hashRecoveryToken(expiredCode), time.Now().Add(-time.Minute).Unix(), time.Now().Add(-20*time.Minute).Unix(),
	)
	body, _ := json.Marshal(recoverEmailConfirmRequest{Code: expiredCode, Password: "newpassword9"})
	req := httptest.NewRequest("POST", "/api/v1/recover/email/confirm", strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expired email code: want 401, got %d", w.Code)
	}

	botTok, err := createBotToken(s.db, "helperbot")
	if err != nil {
		t.Fatalf("createBotToken: %v", err)
	}
	req = httptest.NewRequest("GET", "/api/v1/me/recovery", nil)
	req.Header.Set("Authorization", "Bearer "+botTok)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("bot GET /me/recovery: want 403, got %d", w.Code)
	}

	req = httptest.NewRequest("POST", "/api/v1/me/recovery/code", strings.NewReader(`{"password":""}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+botTok)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("bot POST /me/recovery/code: want 403, got %d", w.Code)
	}

	s.recoveryLimiter = newRateLimiter(2, time.Minute)
	rLimited := gin.New()
	s.mountAPI(rLimited)
	for i := range 2 {
		req = httptest.NewRequest("POST", "/api/v1/recover/code", strings.NewReader(`{"username":"ana","code":"AAAAA","password":"password123"}`))
		req.Header.Set("Content-Type", "application/json")
		w = httptest.NewRecorder()
		rLimited.ServeHTTP(w, req)
		if w.Code == http.StatusTooManyRequests {
			t.Fatalf("attempt %d should not be rate limited", i+1)
		}
	}
	req = httptest.NewRequest("POST", "/api/v1/recover/code", strings.NewReader(`{"username":"ana","code":"AAAAA","password":"password123"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	rLimited.ServeHTTP(w, req)
	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("3rd attempt should be rate limited (429), got %d", w.Code)
	}
}

func TestEmailRecoverySendFailureCleansUpToken(t *testing.T) {
	s, r, _, _ := recoveryTestServer(t, true)
	var attempts atomic.Int32
	failSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer attempts.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"message":"upstream down"}`))
	}))
	t.Cleanup(failSrv.Close)
	s.mailer.baseURL = failSrv.URL
	s.db.Exec(`UPDATE users SET recovery_email = 'ana@example.com' WHERE id = 1`)

	req := httptest.NewRequest("POST", "/api/v1/recover/email/request", strings.NewReader(`{"identifier":"ana"}`))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Body.String() != `{"sent":true}` {
		t.Fatalf("a failed send must look like an unknown account, got %d %s", w.Code, w.Body.String())
	}
	waitFor(t, "unsent token to be deleted", func() bool {
		var n int
		s.db.QueryRow(`SELECT COUNT(*) FROM recovery_tokens WHERE user_id = 1`).Scan(&n)
		return attempts.Load() == 1 && n == 0
	})
}
