package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	recoveryCodeAlphabet  = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	emailRecoveryTTL      = 15 * time.Minute
	emailRecoveryCooldown = time.Minute
)

func generateRecoveryCode(groups, groupLen int) string {
	total := groups * groupLen
	b := make([]byte, total)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	var sb strings.Builder
	sb.Grow(total + groups - 1)
	for i := range total {
		if i > 0 && i%groupLen == 0 {
			sb.WriteByte('-')
		}
		sb.WriteByte(recoveryCodeAlphabet[b[i]&31])
	}
	return sb.String()
}

func normalizeRecoveryCode(raw string) string {
	var sb strings.Builder
	sb.Grow(len(raw))
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c == '-' || c == ' ' || c == '\t' || c == '\r' || c == '\n' {
			continue
		}
		if c >= 'a' && c <= 'z' {
			c -= 'a' - 'A'
		}
		sb.WriteByte(c)
	}
	return sb.String()
}

func hashRecoveryToken(code string) string {
	sum := sha256.Sum256([]byte(normalizeRecoveryCode(code)))
	return hex.EncodeToString(sum[:])
}

func (s *Server) emailClient() *mailer {
	if s.mailer != nil {
		return s.mailer
	}
	if s.cfg != nil && s.cfg.emailEnabled() {
		return newMailer(s.cfg.ResendAPIKey, s.cfg.EmailFrom)
	}
	return nil
}

func (s *Server) emailEnabled() bool {
	return s.emailClient().enabled()
}

type recoverySettingsResponse struct {
	HasRecoveryCode       bool   `json:"hasRecoveryCode"`
	RecoveryCodeCreatedAt int64  `json:"recoveryCodeCreatedAt,omitempty"`
	Email                 string `json:"email"`
	EmailEnabled          bool   `json:"emailEnabled"`
}

func (s *Server) handleGetRecovery(c *gin.Context) {
	user := c.MustGet("user").(User)
	var passHash, email, codeHash string
	var codeCreatedAt int64
	err := s.db.QueryRow(
		`SELECT pass_hash, recovery_email, recovery_code_hash, recovery_code_created_at FROM users WHERE id = ?`,
		user.ID,
	).Scan(&passHash, &email, &codeHash, &codeCreatedAt)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if passHash == "" {
		c.JSON(http.StatusForbidden, gin.H{"error": "bots cannot configure account recovery"})
		return
	}
	emailEnabled := s.emailEnabled()
	if !emailEnabled {
		email = ""
	}
	c.JSON(http.StatusOK, recoverySettingsResponse{
		HasRecoveryCode:       codeHash != "",
		RecoveryCodeCreatedAt: codeCreatedAt,
		Email:                 email,
		EmailEnabled:          emailEnabled,
	})
}

type rotateRecoveryCodeRequest struct {
	Password string `json:"password"`
}

func (s *Server) handleRotateRecoveryCode(c *gin.Context) {
	var req rotateRecoveryCodeRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	user := c.MustGet("user").(User)
	var passHash string
	if err := s.db.QueryRow(`SELECT pass_hash FROM users WHERE id = ?`, user.ID).Scan(&passHash); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if passHash == "" {
		c.JSON(http.StatusForbidden, gin.H{"error": "bots cannot configure account recovery"})
		return
	}
	if !checkPassword(req.Password, passHash) {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid password"})
		return
	}
	code := generateRecoveryCode(4, 5)
	now := time.Now().Unix()
	if _, err := s.db.Exec(
		`UPDATE users SET recovery_code_hash = ?, recovery_code_created_at = ? WHERE id = ?`,
		hashRecoveryToken(code), now, user.ID,
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"code": code, "createdAt": now})
}

type setRecoveryEmailRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (s *Server) handleSetRecoveryEmail(c *gin.Context) {
	if !s.emailEnabled() {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "email recovery is disabled"})
		return
	}
	var req setRecoveryEmailRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	user := c.MustGet("user").(User)
	var passHash string
	if err := s.db.QueryRow(`SELECT pass_hash FROM users WHERE id = ?`, user.ID).Scan(&passHash); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if passHash == "" {
		c.JSON(http.StatusForbidden, gin.H{"error": "bots cannot configure account recovery"})
		return
	}
	if !checkPassword(req.Password, passHash) {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid password"})
		return
	}
	email := strings.TrimSpace(req.Email)
	if email != "" {
		var err error
		email, err = normalizeEmail(email)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid email address"})
			return
		}
	}
	tx, err := s.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE users SET recovery_email = ? WHERE id = ?`, email, user.ID); err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			c.JSON(http.StatusConflict, gin.H{"error": "email address is already in use"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := tx.Exec(`DELETE FROM recovery_tokens WHERE user_id = ?`, user.ID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"email": email})
}

type recoverWithCodeRequest struct {
	Username string `json:"username"`
	Code     string `json:"code"`
	Password string `json:"password"`
}

func (s *Server) handleRecoverWithCode(c *gin.Context) {
	var req recoverWithCodeRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	username := strings.TrimSpace(req.Username)
	code := normalizeRecoveryCode(req.Code)
	if username == "" || code == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "username and recovery code are required"})
		return
	}
	if len(req.Password) < minPassword {
		c.JSON(http.StatusBadRequest, gin.H{"error": "password must be at least 8 characters"})
		return
	}

	newHash := hashPassword(req.Password)
	tx, err := s.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer tx.Rollback()

	var u User
	var passHash, avatar, storedHash string
	var inactive int
	err = tx.QueryRow(
		`SELECT id, username, pass_hash, created_at, status, avatar, inactive, recovery_code_hash FROM users WHERE username = ?`,
		username,
	).Scan(&u.ID, &u.Username, &passHash, &u.CreatedAt, &u.Status, &avatar, &inactive, &storedHash)
	if err != nil || passHash == "" || storedHash == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid username or recovery code"})
		return
	}
	u.Avatar = avatarURL(avatar)
	wantHash := hashRecoveryToken(code)
	if subtle.ConstantTimeCompare([]byte(wantHash), []byte(storedHash)) != 1 {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid username or recovery code"})
		return
	}

	now := time.Now().Unix()
	if _, err := tx.Exec(
		`UPDATE users SET pass_hash = ?, recovery_code_hash = '', recovery_code_created_at = 0, recovery_email = '', last_login_at = ?, inactive = 0 WHERE id = ?`,
		newHash, now, u.ID,
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id = ?`, u.ID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := tx.Exec(`DELETE FROM recovery_tokens WHERE user_id = ?`, u.ID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}

	s.hub.disconnect(func(cl *client) bool { return cl.userID == u.ID })
	u.Inactive = false
	u.Trusted = s.cfg.trusted(u.Username)
	s.finishAuth(c, u, inactive != 0)
}

type recoverEmailRequest struct {
	Identifier string `json:"identifier"`
}

func (s *Server) handleRecoverEmailRequest(c *gin.Context) {
	m := s.emailClient()
	if !m.enabled() {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "email recovery is disabled"})
		return
	}
	var req recoverEmailRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	ident := strings.TrimSpace(req.Identifier)
	if ident == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "username or email is required"})
		return
	}

	var userID int64
	var username, email string
	err := s.db.QueryRow(
		`SELECT id, username, recovery_email FROM users
		 WHERE pass_hash != '' AND recovery_email != '' AND (username = ? OR recovery_email = ?)`,
		ident, strings.ToLower(ident),
	).Scan(&userID, &username, &email)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusOK, gin.H{"sent": true})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}

	go s.sendRecoveryEmail(m, userID, username, email)
	c.JSON(http.StatusOK, gin.H{"sent": true})
}

func (s *Server) sendRecoveryEmail(m *mailer, userID int64, username, email string) {
	now := time.Now().Unix()
	if _, err := s.db.Exec(`DELETE FROM recovery_tokens WHERE expires_at <= ?`, now); err != nil {
		log.Printf("clear expired recovery tokens: %v", err)
		return
	}
	code := generateRecoveryCode(2, 5)
	tokenHash := hashRecoveryToken(code)
	res, err := s.db.Exec(
		`INSERT INTO recovery_tokens (token_hash, user_id, expires_at, created_at)
		 SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (
			SELECT 1 FROM recovery_tokens WHERE user_id = ?2 AND used_at IS NULL AND created_at > ?5
		 )`,
		tokenHash, userID, now+int64(emailRecoveryTTL/time.Second), now, now-int64(emailRecoveryCooldown/time.Second),
	)
	if err != nil {
		log.Printf("save recovery token: %v", err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return
	}
	if err := m.sendRecoveryCode(context.Background(), email, username, code, emailRecoveryTTL); err != nil {
		log.Printf("send recovery email: %v", err)
		if _, err := s.db.Exec(`DELETE FROM recovery_tokens WHERE token_hash = ?`, tokenHash); err != nil {
			log.Printf("delete unsent recovery token: %v", err)
		}
	}
}

type recoverEmailConfirmRequest struct {
	Code     string `json:"code"`
	Password string `json:"password"`
}

func (s *Server) handleRecoverEmailConfirm(c *gin.Context) {
	if !s.emailEnabled() {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "email recovery is disabled"})
		return
	}
	var req recoverEmailConfirmRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	code := normalizeRecoveryCode(req.Code)
	if code == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "recovery code is required"})
		return
	}
	if len(req.Password) < minPassword {
		c.JSON(http.StatusBadRequest, gin.H{"error": "password must be at least 8 characters"})
		return
	}

	now := time.Now().Unix()
	tokenHash := hashRecoveryToken(code)
	newHash := hashPassword(req.Password)
	tx, err := s.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer tx.Rollback()

	var u User
	var avatar string
	var inactive int
	err = tx.QueryRow(
		`SELECT u.id, u.username, u.created_at, u.status, u.avatar, u.inactive
		 FROM recovery_tokens t JOIN users u ON u.id = t.user_id
		 WHERE t.token_hash = ? AND t.used_at IS NULL AND t.expires_at > ? AND u.pass_hash != ''`,
		tokenHash, now,
	).Scan(&u.ID, &u.Username, &u.CreatedAt, &u.Status, &avatar, &inactive)
	if err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid or expired recovery code"})
		return
	}
	u.Avatar = avatarURL(avatar)

	if _, err := tx.Exec(`UPDATE recovery_tokens SET used_at = ? WHERE token_hash = ?`, now, tokenHash); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := tx.Exec(`DELETE FROM recovery_tokens WHERE user_id = ? AND token_hash != ? AND used_at IS NULL`, u.ID, tokenHash); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := tx.Exec(
		`UPDATE users SET pass_hash = ?, recovery_code_hash = '', recovery_code_created_at = 0, last_login_at = ?, inactive = 0 WHERE id = ?`,
		newHash, now, u.ID,
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id = ?`, u.ID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}

	s.hub.disconnect(func(cl *client) bool { return cl.userID == u.ID })
	u.Inactive = false
	u.Trusted = s.cfg.trusted(u.Username)
	s.finishAuth(c, u, inactive != 0)
}
