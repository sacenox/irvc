package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/argon2"
)

const (
	cookieName         = "irvc_session"
	sessionTokenPrefix = "irvc_s_"
	sessionTTL         = 30 * 24 * time.Hour
	inactivityTTL      = 28 * 24 * time.Hour
	inactivityCheck    = time.Hour
	inviteTTL          = 14 * 24 * time.Hour
	argonTime          = 1
	argonMemory        = 64 * 1024
	argonThreads       = 4
	argonKeyLen        = 32
	minPassword        = 8
	maxMessageLen      = 40000
)

func randToken() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func hashPassword(pw string) string {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		panic(err)
	}
	key := argon2.IDKey([]byte(pw), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return base64.RawStdEncoding.EncodeToString(salt) + "$" + base64.RawStdEncoding.EncodeToString(key)
}

func checkPassword(pw, encoded string) bool {
	saltB64, keyB64, ok := strings.Cut(encoded, "$")
	if !ok {
		return false
	}
	salt, err1 := base64.RawStdEncoding.DecodeString(saltB64)
	want, err2 := base64.RawStdEncoding.DecodeString(keyB64)
	if err1 != nil || err2 != nil {
		return false
	}
	got := argon2.IDKey([]byte(pw), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return subtle.ConstantTimeCompare(got, want) == 1
}

func (s *Server) sign(token string) string {
	mac := hmac.New(sha256.New, []byte(s.cfg.SessionSecret))
	mac.Write([]byte(token))
	return token + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (s *Server) verifyToken(signed string) (string, bool) {
	token, sig, ok := strings.Cut(signed, ".")
	if !ok {
		return "", false
	}
	mac := hmac.New(sha256.New, []byte(s.cfg.SessionSecret))
	mac.Write([]byte(token))
	if subtle.ConstantTimeCompare([]byte(sig), []byte(base64.RawURLEncoding.EncodeToString(mac.Sum(nil)))) != 1 {
		return "", false
	}
	return token, true
}

func wantsBearerAuth(c *gin.Context) bool {
	return strings.EqualFold(strings.TrimSpace(c.GetHeader("X-IRVC-Auth")), "bearer")
}

type authResponse struct {
	User
	Token string `json:"token"`
}

func (s *Server) createSession(userID int64) (string, error) {
	token := randToken()
	expires := time.Now().Add(sessionTTL)
	if _, err := s.db.Exec(
		`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`,
		token, userID, expires.Unix(),
	); err != nil {
		return "", err
	}
	return s.sign(token), nil
}

func (s *Server) setSession(c *gin.Context, userID int64) error {
	signed, err := s.createSession(userID)
	if err != nil {
		return err
	}
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     cookieName,
		Value:    signed,
		Path:     "/",
		Expires:  time.Now().Add(sessionTTL),
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
	})
	return nil
}

func (s *Server) sessionUser(id string) (User, bool) {
	var u User
	var avatar string
	var inactive int
	err := s.db.QueryRow(
		`SELECT u.id, u.username, u.created_at, u.status, u.avatar, u.inactive FROM sessions s JOIN users u ON u.id = s.user_id
		 WHERE s.id = ? AND s.expires_at > ? AND u.inactive = 0`,
		id, time.Now().Unix(),
	).Scan(&u.ID, &u.Username, &u.CreatedAt, &u.Status, &avatar, &inactive)
	if err != nil {
		return User{}, false
	}
	u.Avatar = avatarURL(avatar)
	u.Inactive = inactive != 0
	u.Trusted = s.cfg.trusted(u.Username)
	return u, true
}

func (s *Server) bearerSessionID(header string) (string, bool) {
	token, ok := strings.CutPrefix(header, "Bearer ")
	if !ok {
		return "", false
	}
	signed, ok := strings.CutPrefix(strings.TrimSpace(token), sessionTokenPrefix)
	if !ok {
		return "", false
	}
	return s.verifyToken(signed)
}

func (s *Server) requestSession(c *gin.Context) (string, bool) {
	if auth := c.GetHeader("Authorization"); auth != "" {
		return s.bearerSessionID(auth)
	}
	cookie, err := c.Cookie(cookieName)
	if err != nil {
		return "", false
	}
	return s.verifyToken(cookie)
}

func (s *Server) currentUser(c *gin.Context) (User, bool) {
	if auth := c.GetHeader("Authorization"); auth != "" {
		return s.bearerUser(auth)
	}
	id, ok := s.requestSession(c)
	if !ok {
		return User{}, false
	}
	return s.sessionUser(id)
}

func (s *Server) requireAuth(c *gin.Context) {
	u, ok := s.currentUser(c)
	if !ok {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}
	c.Set("user", u)
	s.db.Exec(`DELETE FROM sessions WHERE expires_at <= ?`, time.Now().Unix())
	c.Next()
}

func (s *Server) requireTrusted(c *gin.Context) {
	if !c.MustGet("user").(User).Trusted {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "only trusted users can create or delete channels"})
	}
}

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (s *Server) handleLogin(c *gin.Context) {
	var req loginRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	var u User
	var avatar string
	var inactive int
	err := s.db.QueryRow(
		`SELECT id, username, pass_hash, created_at, status, avatar, inactive FROM users WHERE username = ?`,
		req.Username,
	).Scan(&u.ID, &u.Username, &u.PassHash, &u.CreatedAt, &u.Status, &avatar, &inactive)
	if err != nil || !checkPassword(req.Password, u.PassHash) {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid username or password"})
		return
	}
	if _, err := s.db.Exec(
		`UPDATE users SET last_login_at = ?, inactive = 0 WHERE id = ?`,
		time.Now().Unix(), u.ID,
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	u.Avatar = avatarURL(avatar)
	u.Inactive = false
	u.Trusted = s.cfg.trusted(u.Username)
	s.finishAuth(c, u, inactive != 0)
}

func (s *Server) finishAuth(c *gin.Context, u User, broadcastPresence bool) {
	var token string
	if wantsBearerAuth(c) {
		signed, err := s.createSession(u.ID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "session"})
			return
		}
		token = sessionTokenPrefix + signed
	} else if err := s.setSession(c, u.ID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "session"})
		return
	}
	if broadcastPresence && s.hub != nil {
		s.hub.broadcastPresence()
	}
	if token != "" {
		c.JSON(http.StatusOK, authResponse{User: u, Token: token})
		return
	}
	c.JSON(http.StatusOK, u)
}

func (s *Server) handleLogout(c *gin.Context) {
	if id, ok := s.requestSession(c); ok {
		if _, err := s.db.Exec(`DELETE FROM sessions WHERE id = ?`, id); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
		s.hub.disconnect(func(cl *client) bool { return cl.sessionID == id })
	}
	if c.GetHeader("Authorization") == "" {
		http.SetCookie(c.Writer, &http.Cookie{Name: cookieName, Value: "", Path: "/", MaxAge: -1})
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) handleMe(c *gin.Context) {
	c.JSON(http.StatusOK, c.MustGet("user").(User))
}

const maxStatusRunes = 120

func normalizeSingleLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

type statusRequest struct {
	Status string `json:"status"`
}

func (s *Server) handleSetStatus(c *gin.Context) {
	var req statusRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	status := normalizeSingleLine(req.Status)
	if utf8.RuneCountInString(status) > maxStatusRunes {
		c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("status too long (max %d chars)", maxStatusRunes)})
		return
	}
	user := c.MustGet("user").(User)
	if _, err := s.db.Exec(`UPDATE users SET status = ? WHERE id = ?`, status, user.ID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	user.Status = status
	s.hub.broadcastPresence()
	c.JSON(http.StatusOK, user)
}

type userSummary struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
	Status   string `json:"status,omitempty"`
	Avatar   string `json:"avatar,omitempty"`
	Inactive bool   `json:"inactive,omitempty"`
}

func (s *Server) handleUsers(c *gin.Context) {
	if s.hub != nil {
		if n, err := s.hub.syncInactive(time.Now()); err == nil && n > 0 {
			s.hub.broadcastPresence()
		}
	}
	rows, err := s.db.Query(`SELECT id, username, status, avatar, inactive FROM users ORDER BY username`)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer rows.Close()
	users := []userSummary{}
	for rows.Next() {
		var u userSummary
		var avatar string
		var inactive int
		if err := rows.Scan(&u.ID, &u.Username, &u.Status, &avatar, &inactive); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
		u.Avatar = avatarURL(avatar)
		u.Inactive = inactive != 0
		users = append(users, u)
	}
	c.JSON(http.StatusOK, users)
}

type claimRequest struct {
	Token    string `json:"token"`
	Username string `json:"username"`
	Password string `json:"password"`
}

func validUsername(name string) bool {
	if len(name) < 3 || len(name) > 32 {
		return false
	}
	for _, r := range name {
		ok := r == '_' || r == '-' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
		if !ok {
			return false
		}
	}
	return true
}

func (s *Server) handleClaim(c *gin.Context) {
	var req claimRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	if !validUsername(req.Username) || len(req.Password) < minPassword {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid username or password too short"})
		return
	}
	passHash := hashPassword(req.Password)
	tx, err := s.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer tx.Rollback()

	var usedBy sql.NullInt64
	var expires int64
	err = tx.QueryRow(`SELECT used_by, expires_at FROM invites WHERE token = ?`, req.Token).Scan(&usedBy, &expires)
	if err != nil || usedBy.Valid || expires < time.Now().Unix() {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid or expired invite"})
		return
	}
	var taken bool
	if err := tx.QueryRow(
		`SELECT EXISTS(SELECT 1 FROM users WHERE username = ? COLLATE NOCASE)`, req.Username,
	).Scan(&taken); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if taken {
		c.JSON(http.StatusConflict, gin.H{"error": "username taken"})
		return
	}
	now := time.Now().Unix()
	res, err := tx.Exec(
		`INSERT INTO users (username, pass_hash, created_at, last_login_at, inactive) VALUES (?, ?, ?, ?, 0)`,
		req.Username, passHash, now, now,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	userID, _ := res.LastInsertId()
	if _, err := tx.Exec(
		`UPDATE invites SET used_by = ?, used_at = ? WHERE token = ?`,
		userID, now, req.Token,
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := tx.Exec(
		`INSERT INTO read_state (user_id, channel_id, last_read_message_id, updated_at)
		 SELECT ?, c.id, COALESCE((SELECT MAX(m.id) FROM messages m WHERE m.channel_id = c.id AND m.thread_root_id IS NULL), 0), ?
		 FROM channels c WHERE c.type = 'text'`,
		userID, now,
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	u := User{ID: userID, Username: req.Username, CreatedAt: now, Trusted: s.cfg.trusted(req.Username)}
	s.finishAuth(c, u, true)
}

func (s *Server) handleInviteInfo(c *gin.Context) {
	var usedBy sql.NullInt64
	var expires int64
	err := s.db.QueryRow(
		`SELECT used_by, expires_at FROM invites WHERE token = ?`, c.Param("token"),
	).Scan(&usedBy, &expires)
	if err != nil || usedBy.Valid || expires < time.Now().Unix() {
		c.JSON(http.StatusNotFound, gin.H{"error": "invalid or expired invite"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"valid": true})
}

func (s *Server) handleCreateInvite(c *gin.Context) {
	user := c.MustGet("user").(User)
	token := randToken()
	expires := time.Now().Add(inviteTTL).Unix()
	if _, err := s.db.Exec(
		`INSERT INTO invites (token, created_by, expires_at) VALUES (?, ?, ?)`,
		token, user.ID, expires,
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"token": token, "expiresAt": expires})
}

type rateLimiter struct {
	mu     sync.Mutex
	hits   map[string][]time.Time
	limit  int
	window time.Duration
}

func newRateLimiter(limit int, window time.Duration) *rateLimiter {
	return &rateLimiter{hits: map[string][]time.Time{}, limit: limit, window: window}
}

func (rl *rateLimiter) allow(key string) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-rl.window)
	kept := rl.hits[key][:0]
	for _, t := range rl.hits[key] {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	rl.hits[key] = kept
	if len(kept) >= rl.limit {
		return false
	}
	rl.hits[key] = append(kept, now)
	return true
}

func (s *Server) rateLimited(rl *rateLimiter) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !rl.allow(c.ClientIP()) {
			c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{"error": "too many requests"})
			return
		}
		c.Next()
	}
}
