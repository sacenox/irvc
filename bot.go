package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
)

const botTokenPrefix = "irvc_"

func hashBotToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func createBotToken(db *sql.DB, username string) (string, error) {
	if !validUsername(username) {
		return "", fmt.Errorf("invalid bot username %q: use 3-32 letters, digits, _ or -", username)
	}
	now := time.Now().Unix()
	tx, err := db.Begin()
	if err != nil {
		return "", fmt.Errorf("begin tx: %w", err)
	}
	defer tx.Rollback()

	var userID int64
	var passHash string
	err = tx.QueryRow(`SELECT id, pass_hash FROM users WHERE username = ?`, username).Scan(&userID, &passHash)
	if errors.Is(err, sql.ErrNoRows) {
		var taken bool
		if err := tx.QueryRow(
			`SELECT EXISTS(SELECT 1 FROM users WHERE username = ? COLLATE NOCASE)`, username,
		).Scan(&taken); err != nil {
			return "", fmt.Errorf("lookup user %q: %w", username, err)
		}
		if taken {
			return "", fmt.Errorf("username %q is taken with different capitalization", username)
		}
		res, err := tx.Exec(
			`INSERT INTO users (username, pass_hash, created_at, last_login_at, inactive) VALUES (?, '', ?, ?, 0)`,
			username, now, now,
		)
		if err != nil {
			return "", fmt.Errorf("create bot user %q: %w", username, err)
		}
		userID, _ = res.LastInsertId()
	} else if err != nil {
		return "", fmt.Errorf("lookup user %q: %w", username, err)
	} else if passHash != "" {
		return "", fmt.Errorf("username %q belongs to a human account", username)
	}

	token := botTokenPrefix + randToken()
	for strings.HasPrefix(token, sessionTokenPrefix) {
		token = botTokenPrefix + randToken()
	}
	if _, err := tx.Exec(
		`INSERT INTO bot_tokens (user_id, token_hash, created_at) VALUES (?, ?, ?)`,
		userID, hashBotToken(token), now,
	); err != nil {
		return "", fmt.Errorf("save bot token: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return "", fmt.Errorf("commit bot token: %w", err)
	}
	return token, nil
}

type botSummary struct {
	Username string
	Tokens   int
}

func listBots(db *sql.DB) ([]botSummary, error) {
	rows, err := db.Query(
		`SELECT u.username, COUNT(t.id)
		 FROM users u LEFT JOIN bot_tokens t ON t.user_id = u.id
		 WHERE u.pass_hash = ''
		 GROUP BY u.id
		 ORDER BY u.username`,
	)
	if err != nil {
		return nil, fmt.Errorf("list bots: %w", err)
	}
	defer rows.Close()
	bots := []botSummary{}
	for rows.Next() {
		var b botSummary
		if err := rows.Scan(&b.Username, &b.Tokens); err != nil {
			return nil, fmt.Errorf("scan bot: %w", err)
		}
		bots = append(bots, b)
	}
	return bots, rows.Err()
}

func revokeBotTokens(db *sql.DB, username string) (int64, error) {
	var userID int64
	err := db.QueryRow(`SELECT id FROM users WHERE username = ? AND pass_hash = ''`, username).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, fmt.Errorf("no bot account %q", username)
	}
	if err != nil {
		return 0, fmt.Errorf("lookup bot %q: %w", username, err)
	}
	res, err := db.Exec(`DELETE FROM bot_tokens WHERE user_id = ?`, userID)
	if err != nil {
		return 0, fmt.Errorf("revoke tokens for %q: %w", username, err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func (s *Server) bearerUser(header string) (User, bool) {
	token, ok := strings.CutPrefix(header, "Bearer ")
	if !ok {
		return User{}, false
	}
	token = strings.TrimSpace(token)
	if token == "" {
		return User{}, false
	}
	if signed, ok := strings.CutPrefix(token, sessionTokenPrefix); ok {
		id, ok := s.verifyToken(signed)
		if !ok {
			return User{}, false
		}
		return s.sessionUser(id)
	}
	var u User
	var avatar string
	var lastLoginAt int64
	var inactive int
	err := s.db.QueryRow(
		`SELECT u.id, u.username, u.created_at, u.status, u.avatar, u.last_login_at, u.inactive
		 FROM bot_tokens t JOIN users u ON u.id = t.user_id
		 WHERE t.token_hash = ? AND u.pass_hash = ''`,
		hashBotToken(token),
	).Scan(&u.ID, &u.Username, &u.CreatedAt, &u.Status, &avatar, &lastLoginAt, &inactive)
	if err != nil {
		return User{}, false
	}
	u.Avatar = avatarURL(avatar)
	now := time.Now().Unix()
	if inactive != 0 {
		if _, err := s.db.Exec(`UPDATE users SET last_login_at = ?, inactive = 0 WHERE id = ?`, now, u.ID); err == nil {
			if s.hub != nil {
				s.hub.broadcastPresence()
			}
		}
	} else if now-lastLoginAt >= int64(inactivityCheck/time.Second) {
		_, _ = s.db.Exec(`UPDATE users SET last_login_at = ? WHERE id = ?`, now, u.ID)
	}
	u.Inactive = false
	u.Trusted = s.cfg.trusted(u.Username)
	return u, true
}

func runBotCommand(db *sql.DB, args []string, out io.Writer) error {
	if len(args) == 0 {
		return errors.New("usage: irvc bot <create <username> | list | revoke <username>>")
	}
	switch args[0] {
	case "create":
		if len(args) != 2 {
			return errors.New("usage: irvc bot create <username>")
		}
		token, err := createBotToken(db, args[1])
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "bot:   %s\n", args[1])
		fmt.Fprintf(out, "token: %s\n", token)
		return nil
	case "list":
		if len(args) != 1 {
			return errors.New("usage: irvc bot list")
		}
		bots, err := listBots(db)
		if err != nil {
			return err
		}
		if len(bots) == 0 {
			fmt.Fprintln(out, "no bots")
			return nil
		}
		for _, b := range bots {
			fmt.Fprintf(out, "%s\t%d tokens\n", b.Username, b.Tokens)
		}
		return nil
	case "revoke":
		if len(args) != 2 {
			return errors.New("usage: irvc bot revoke <username>")
		}
		n, err := revokeBotTokens(db, args[1])
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "revoked %d tokens for %s\n", n, args[1])
		return nil
	default:
		return fmt.Errorf("unknown bot subcommand %q: use create, list, or revoke", args[0])
	}
}
