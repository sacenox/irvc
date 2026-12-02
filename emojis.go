package main

import (
	"database/sql"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/gin-gonic/gin"
)

const maxEmojiBytes = 256 << 10

type CustomEmoji struct {
	Name      string `json:"name"`
	URL       string `json:"url"`
	Source    string `json:"source"`
	CreatedBy int64  `json:"createdBy,omitempty"`
}

var (
	emojiNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,30}[a-z0-9]$`)
	emojiFilePattern = regexp.MustCompile(`^[A-Za-z0-9_-]+\.(png|jpg|jpeg|gif|webp)$`)
	emojiImageExt    = map[string]string{
		"image/png":  ".png",
		"image/jpeg": ".jpg",
		"image/gif":  ".gif",
		"image/webp": ".webp",
	}
	emojiFileExts = []string{".png", ".gif", ".webp", ".jpg", ".jpeg"}
)

func (s *Server) allCustomEmojis() ([]CustomEmoji, error) {
	if !s.cfg.CustomEmojis {
		return []CustomEmoji{}, nil
	}
	byName := map[string]CustomEmoji{}
	for _, e := range loadPackEmojis(s.cfg.EmojiDir) {
		byName[e.Name] = e
	}
	rows, err := s.db.Query(`SELECT name, media_name, COALESCE(created_by, 0) FROM emojis ORDER BY name ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var name, mediaName string
		var createdBy int64
		if err := rows.Scan(&name, &mediaName, &createdBy); err != nil {
			return nil, err
		}
		byName[name] = CustomEmoji{
			Name:      name,
			URL:       "/api/media/" + mediaName,
			Source:    "upload",
			CreatedBy: createdBy,
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]CustomEmoji, 0, len(byName))
	for _, e := range byName {
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func loadPackEmojis(dir string) []CustomEmoji {
	if strings.TrimSpace(dir) == "" {
		return nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []CustomEmoji
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		fname := entry.Name()
		lower := strings.ToLower(fname)
		if !emojiFilePattern.MatchString(lower) {
			continue
		}
		ext := filepath.Ext(lower)
		stem := strings.TrimSuffix(lower, ext)
		if !emojiNamePattern.MatchString(stem) {
			continue
		}
		out = append(out, CustomEmoji{
			Name:   stem,
			URL:    "/api/emojis/file/" + fname,
			Source: "pack",
		})
	}
	return out
}

func (s *Server) hasCustomEmoji(name string) bool {
	if !s.cfg.CustomEmojis || !emojiNamePattern.MatchString(name) {
		return false
	}
	var exists int
	if err := s.db.QueryRow(`SELECT 1 FROM emojis WHERE name = ?`, name).Scan(&exists); err == nil {
		return true
	}
	if strings.TrimSpace(s.cfg.EmojiDir) == "" {
		return false
	}
	for _, ext := range emojiFileExts {
		if st, err := os.Stat(filepath.Join(s.cfg.EmojiDir, name+ext)); err == nil && !st.IsDir() {
			return true
		}
	}
	return false
}

func isUnicodeEmoji(s string) bool {
	if len(s) == 0 || len(s) > 32 {
		return false
	}
	count := 0
	hasEmoji := false
	for _, r := range s {
		count++
		if count > 10 {
			return false
		}
		if unicode.IsSpace(r) || unicode.IsControl(r) || r == ':' {
			return false
		}
		if r < 128 && (unicode.IsLetter(r) || r == '<' || r == '>' || r == '"' || r == '\'') {
			return false
		}
		if r >= 0x2000 {
			hasEmoji = true
		}
	}
	return hasEmoji
}

func (s *Server) isValidReaction(key string) bool {
	if validReactions[key] {
		return true
	}
	if len(key) > 2 && strings.HasPrefix(key, ":") && strings.HasSuffix(key, ":") {
		return s.hasCustomEmoji(key[1 : len(key)-1])
	}
	return isUnicodeEmoji(key)
}

func (s *Server) handleEmojis(c *gin.Context) {
	list, err := s.allCustomEmojis()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"enabled": s.cfg.CustomEmojis, "emojis": list})
}

func (s *Server) handleEmojiFile(c *gin.Context) {
	if !s.cfg.CustomEmojis || strings.TrimSpace(s.cfg.EmojiDir) == "" {
		c.Status(http.StatusNotFound)
		return
	}
	name := c.Param("name")
	if !emojiFilePattern.MatchString(strings.ToLower(name)) {
		c.Status(http.StatusNotFound)
		return
	}
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Cache-Control", "public, max-age=86400")
	c.File(filepath.Join(s.cfg.EmojiDir, name))
}

func (s *Server) handleCreateEmoji(c *gin.Context) {
	if !s.cfg.CustomEmojis {
		c.JSON(http.StatusForbidden, gin.H{"error": "custom emojis disabled"})
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxEmojiBytes+16*1024)
	name := strings.ToLower(strings.Trim(strings.TrimSpace(c.PostForm("name")), ":"))
	if !emojiNamePattern.MatchString(name) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "emoji name must be 2-32 lowercase letters, digits, _ or -"})
		return
	}
	file, err := c.FormFile("file")
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "emoji image is larger than 256 KB"})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
		return
	}
	if file.Size > maxEmojiBytes {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "emoji image is larger than 256 KB"})
		return
	}
	f, err := file.Open()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "open"})
		return
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxEmojiBytes+1))
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "read"})
		return
	}
	if len(data) == 0 || len(data) > maxEmojiBytes {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "emoji image is larger than 256 KB"})
		return
	}
	ext, ok := emojiImageExt[http.DetectContentType(data)]
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "unsupported image type (use png, gif, jpg, or webp)"})
		return
	}
	mediaFile := randToken() + ext
	dstPath := filepath.Join(s.cfg.MediaDir, mediaFile)
	if err := os.WriteFile(dstPath, data, 0o644); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	user := c.MustGet("user").(User)
	_, err = s.db.Exec(
		`INSERT INTO emojis (name, media_name, created_by, created_at) VALUES (?, ?, ?, ?)`,
		name, mediaFile, user.ID, time.Now().Unix(),
	)
	if err != nil {
		_ = os.Remove(dstPath)
		c.JSON(http.StatusConflict, gin.H{"error": "emoji name already exists"})
		return
	}
	emoji := CustomEmoji{
		Name:      name,
		URL:       "/api/media/" + mediaFile,
		Source:    "upload",
		CreatedBy: user.ID,
	}
	s.hub.broadcast(event{Type: "emoji_add", Emoji: &emoji})
	c.JSON(http.StatusOK, emoji)
}

func (s *Server) handleDeleteEmoji(c *gin.Context) {
	if !s.cfg.CustomEmojis {
		c.JSON(http.StatusForbidden, gin.H{"error": "custom emojis disabled"})
		return
	}
	name := strings.ToLower(strings.Trim(strings.TrimSpace(c.Param("name")), ":"))
	var mediaFile string
	err := s.db.QueryRow(`SELECT media_name FROM emojis WHERE name = ?`, name).Scan(&mediaFile)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusNotFound, gin.H{"error": "emoji not found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := s.db.Exec(`DELETE FROM emojis WHERE name = ?`, name); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	_ = os.Remove(filepath.Join(s.cfg.MediaDir, mediaFile))
	s.hub.broadcast(event{Type: "emoji_delete", EmojiName: name})
	c.Status(http.StatusNoContent)
}
