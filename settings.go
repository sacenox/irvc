package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
)

type schemeSettings struct {
	Name   string   `json:"name"`
	Colors []string `json:"colors"`
}

type overrideSettings struct {
	Light map[string]string `json:"light"`
	Dark  map[string]string `json:"dark"`
}

type themeSettings struct {
	Mode      string           `json:"mode"`
	Preset    string           `json:"preset"`
	Base      string           `json:"base"`
	Overrides overrideSettings `json:"overrides"`
	Scheme    *schemeSettings  `json:"scheme"`
	Skittles  bool             `json:"skittles"`
}

type syncedSettings struct {
	Theme             *themeSettings `json:"theme,omitempty"`
	Font              *string        `json:"font,omitempty"`
	MonoFont          *string        `json:"monoFont,omitempty"`
	FontSize          *int           `json:"fontSize,omitempty"`
	TypingIndicator   *bool          `json:"typingIndicator,omitempty"`
	HidePreviews      *bool          `json:"hidePreviews,omitempty"`
	CollapsePreviews  *bool          `json:"collapsePreviews,omitempty"`
	ShowCustomEmojis  *bool          `json:"showCustomEmojis,omitempty"`
	EmojiAutocomplete *bool          `json:"emojiAutocomplete,omitempty"`
	ShowAvatars       *bool          `json:"showAvatars,omitempty"`
	JoinSound         *bool          `json:"joinSound,omitempty"`
	RingSound         *bool          `json:"ringSound,omitempty"`
}

type channelPrefs struct {
	ChannelID    int64 `json:"channelId"`
	MuteEveryone bool  `json:"muteEveryone"`
	MuteHere     bool  `json:"muteHere"`
	Hidden       bool  `json:"hidden"`
}

type channelPrefsPatch struct {
	MuteEveryone *bool `json:"muteEveryone"`
	MuteHere     *bool `json:"muteHere"`
	Hidden       *bool `json:"hidden"`
}

type userPrefs struct {
	Settings json.RawMessage `json:"settings"`
	Channels []channelPrefs  `json:"channels"`
}

type importPrefsRequest struct {
	Settings *syncedSettings `json:"settings"`
	Channels []channelPrefs  `json:"channels"`
}

var (
	themeNamePattern  = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)
	themeTokenPattern = regexp.MustCompile(`^[a-zA-Z]{1,16}$`)
	themeColorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{3,8}$`)
	uiFonts           = []string{"figtree", "system", "jetbrains-mono", "system-mono"}
	monoFonts         = []string{"jetbrains-mono", "system-mono"}
)

const (
	minFontSize      = 13
	maxFontSize      = 22
	maxThemeTokens   = 16
	maxSchemeColors  = 32
	maxSchemeNameLen = 100
)

func (t themeSettings) validate() error {
	if t.Mode != "light" && t.Mode != "dark" {
		return errors.New("theme.mode must be light or dark")
	}
	if !themeNamePattern.MatchString(t.Preset) || !themeNamePattern.MatchString(t.Base) {
		return errors.New("theme.preset and theme.base must be theme names")
	}
	for _, colors := range []map[string]string{t.Overrides.Light, t.Overrides.Dark} {
		if len(colors) > maxThemeTokens {
			return errors.New("theme.overrides has too many tokens")
		}
		for token, color := range colors {
			if !themeTokenPattern.MatchString(token) || !themeColorPattern.MatchString(color) {
				return fmt.Errorf("theme.overrides.%q must be a hex color", token)
			}
		}
	}
	if t.Scheme == nil {
		return nil
	}
	if t.Scheme.Name == "" || len(t.Scheme.Name) > maxSchemeNameLen || len(t.Scheme.Colors) > maxSchemeColors {
		return errors.New("theme.scheme has an invalid name or too many colors")
	}
	for _, color := range t.Scheme.Colors {
		if !themeColorPattern.MatchString(color) {
			return errors.New("theme.scheme.colors must be hex colors")
		}
	}
	return nil
}

func (s syncedSettings) validate() error {
	if s.Theme != nil {
		if err := s.Theme.validate(); err != nil {
			return err
		}
	}
	if s.Font != nil && !slices.Contains(uiFonts, *s.Font) {
		return errors.New("unknown font")
	}
	if s.MonoFont != nil && !slices.Contains(monoFonts, *s.MonoFont) {
		return errors.New("unknown monoFont")
	}
	if s.FontSize != nil && (*s.FontSize < minFontSize || *s.FontSize > maxFontSize) {
		return fmt.Errorf("fontSize must be between %d and %d", minFontSize, maxFontSize)
	}
	return nil
}

func (s syncedSettings) fields() (map[string]json.RawMessage, error) {
	data, err := json.Marshal(s)
	if err != nil {
		return nil, err
	}
	fields := map[string]json.RawMessage{}
	return fields, json.Unmarshal(data, &fields)
}

func decodeStrict(c *gin.Context, v any) bool {
	dec := json.NewDecoder(c.Request.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request: " + err.Error()})
		return false
	}
	return true
}

func (s *Server) loadPrefs(userID int64) (userPrefs, error) {
	prefs := userPrefs{Channels: []channelPrefs{}}
	var data string
	err := s.db.QueryRow(`SELECT data FROM user_settings WHERE user_id = ?`, userID).Scan(&data)
	switch {
	case err == nil:
		prefs.Settings = json.RawMessage(data)
	case !errors.Is(err, sql.ErrNoRows):
		return prefs, err
	}
	rows, err := s.db.Query(
		`SELECT channel_id, mute_everyone, mute_here, hidden FROM channel_prefs WHERE user_id = ? ORDER BY channel_id`,
		userID,
	)
	if err != nil {
		return prefs, err
	}
	defer rows.Close()
	for rows.Next() {
		var p channelPrefs
		if err := rows.Scan(&p.ChannelID, &p.MuteEveryone, &p.MuteHere, &p.Hidden); err != nil {
			return prefs, err
		}
		prefs.Channels = append(prefs.Channels, p)
	}
	return prefs, rows.Err()
}

func (s *Server) respondPrefs(c *gin.Context, userID int64, changed bool) {
	prefs, err := s.loadPrefs(userID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if changed {
		s.hub.sendTo(event{Type: "settings", Prefs: &prefs}, userID)
	}
	c.JSON(http.StatusOK, prefs)
}

func (s *Server) handleGetSettings(c *gin.Context) {
	s.respondPrefs(c, c.MustGet("user").(User).ID, false)
}

func (s *Server) saveSettings(userID int64, fields map[string]json.RawMessage) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	if _, err := tx.Exec(
		`INSERT OR IGNORE INTO user_settings (user_id, data, updated_at) VALUES (?, '{}', ?)`, userID, now,
	); err != nil {
		return err
	}
	for key, value := range fields {
		if _, err := tx.Exec(
			`UPDATE user_settings SET data = json_set(data, '$.' || ?, json(?)), updated_at = ? WHERE user_id = ?`,
			key, string(value), now, userID,
		); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Server) handleUpdateSettings(c *gin.Context) {
	var req syncedSettings
	if !decodeStrict(c, &req) {
		return
	}
	if err := req.validate(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	fields, err := req.fields()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "encode settings"})
		return
	}
	if len(fields) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "no settings to update"})
		return
	}
	user := c.MustGet("user").(User)
	s.prefsMu.Lock()
	defer s.prefsMu.Unlock()
	if err := s.saveSettings(user.ID, fields); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.respondPrefs(c, user.ID, true)
}

func (s *Server) inChannel(channelID, userID int64) bool {
	_, users, err := channelUsers(s.db, channelID)
	return err == nil && slices.Contains(users, userID)
}

func (s *Server) importPrefs(userID int64, fields map[string]json.RawMessage, channels []channelPrefs) error {
	current, err := s.loadPrefs(userID)
	if err != nil {
		return err
	}
	if current.Settings == nil && len(fields) > 0 {
		if err := s.saveSettings(userID, fields); err != nil {
			return err
		}
	}
	if len(current.Channels) > 0 {
		return nil
	}
	now := time.Now().Unix()
	for _, p := range channels {
		if !s.inChannel(p.ChannelID, userID) {
			continue
		}
		if _, err := s.db.Exec(
			`INSERT OR IGNORE INTO channel_prefs (user_id, channel_id, mute_everyone, mute_here, hidden, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
			userID, p.ChannelID, p.MuteEveryone, p.MuteHere, p.Hidden, now,
		); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) handleImportSettings(c *gin.Context) {
	var req importPrefsRequest
	if !decodeStrict(c, &req) {
		return
	}
	var fields map[string]json.RawMessage
	if req.Settings != nil {
		if err := req.Settings.validate(); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		var err error
		if fields, err = req.Settings.fields(); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "encode settings"})
			return
		}
	}
	user := c.MustGet("user").(User)
	s.prefsMu.Lock()
	defer s.prefsMu.Unlock()
	if err := s.importPrefs(user.ID, fields, req.Channels); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.respondPrefs(c, user.ID, true)
}

func (s *Server) handleUpdateChannelPrefs(c *gin.Context) {
	channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
		return
	}
	var req channelPrefsPatch
	if !decodeStrict(c, &req) {
		return
	}
	if req.MuteEveryone == nil && req.MuteHere == nil && req.Hidden == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "no preferences to update"})
		return
	}
	user := c.MustGet("user").(User)
	if !s.inChannel(channelID, user.ID) {
		c.JSON(http.StatusNotFound, gin.H{"error": "channel not found"})
		return
	}
	s.prefsMu.Lock()
	defer s.prefsMu.Unlock()
	if _, err := s.db.Exec(
		`INSERT INTO channel_prefs (user_id, channel_id, mute_everyone, mute_here, hidden, updated_at)
		 VALUES (?1, ?2, COALESCE(?3, 0), COALESCE(?4, 0), COALESCE(?5, 0), ?6)
		 ON CONFLICT(user_id, channel_id) DO UPDATE SET
		   mute_everyone = COALESCE(?3, mute_everyone),
		   mute_here = COALESCE(?4, mute_here),
		   hidden = COALESCE(?5, hidden),
		   updated_at = ?6`,
		user.ID, channelID, req.MuteEveryone, req.MuteHere, req.Hidden, time.Now().Unix(),
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.respondPrefs(c, user.ID, true)
}
