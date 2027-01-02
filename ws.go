package main

import (
	"database/sql"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

type event struct {
	Type         string                     `json:"type"`
	Message      *Message                   `json:"message,omitempty"`
	Users        []string                   `json:"users,omitempty"`
	Roster       []userSummary              `json:"roster,omitempty"`
	Voice        map[string][]VoiceOccupant `json:"voice,omitempty"`
	Channel      *Channel                   `json:"channel,omitempty"`
	ChannelID    int64                      `json:"channelId,omitempty"`
	ThreadRootID int64                      `json:"threadRootId,omitempty"`
	Username     string                     `json:"username,omitempty"`
	Emoji        *CustomEmoji               `json:"emoji,omitempty"`
	EmojiName    string                     `json:"emojiName,omitempty"`
	Build        string                     `json:"build,omitempty"`

	LastReadMessageID int64      `json:"lastReadMessageId,omitempty"`
	Prefs             *userPrefs `json:"prefs,omitempty"`
}

type VoiceOccupant struct {
	Name     string `json:"name"`
	Muted    bool   `json:"muted"`
	Deafened bool   `json:"deafened"`
}

type wsIn struct {
	Type      string `json:"type"`
	ChannelID int64  `json:"channelId"`
	Muted     bool   `json:"muted"`
	Deafened  bool   `json:"deafened"`
}

type client struct {
	hub       *hub
	userID    int64
	sessionID string
	username  string
	voiceID   int64
	typedAt   time.Time
	muted     bool
	deafened  bool
	conn      *websocket.Conn
	send      chan []byte
}

type hub struct {
	mu      sync.Mutex
	clients map[int64]map[*client]bool
	voice   map[int64]map[*client]bool
	db      *sql.DB
	build   *frontendBuild
}

func newHub(db *sql.DB) *hub {
	return &hub{
		clients: map[int64]map[*client]bool{},
		voice:   map[int64]map[*client]bool{},
		db:      db,
		build:   newFrontendBuild(filepath.Join("web", "dist", "index.html")),
	}
}

func (h *hub) buildID() string {
	if h.build == nil {
		return ""
	}
	return h.build.ID()
}

func (h *hub) register(c *client) {
	h.mu.Lock()
	if h.clients[c.userID] == nil {
		h.clients[c.userID] = map[*client]bool{}
	}
	h.clients[c.userID][c] = true
	h.mu.Unlock()
	h.broadcastPresence()
}

func (h *hub) removeLocked(c *client) bool {
	set, ok := h.clients[c.userID]
	if !ok || !set[c] {
		return false
	}
	delete(set, c)
	if len(set) == 0 {
		delete(h.clients, c.userID)
	}
	h.clearVoiceLocked(c)
	if c.send != nil {
		close(c.send)
	}
	return true
}

func (h *hub) enqueueLocked(c *client, data []byte, dropped *[]*client) {
	if c.send == nil {
		return
	}
	select {
	case c.send <- data:
	default:
		if h.removeLocked(c) {
			*dropped = append(*dropped, c)
		}
	}
}

func (h *hub) closeDropped(dropped []*client) {
	if len(dropped) == 0 {
		return
	}
	for _, c := range dropped {
		if c.conn != nil {
			_ = c.conn.Close()
		}
	}
	h.broadcastPresence()
}

func (h *hub) unregister(c *client) {
	h.mu.Lock()
	removed := h.removeLocked(c)
	h.mu.Unlock()
	if c.conn != nil {
		_ = c.conn.Close()
	}
	if removed {
		h.broadcastPresence()
	}
}

func (h *hub) disconnect(match func(*client) bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, set := range h.clients {
		for c := range set {
			if match(c) && c.conn != nil {
				c.conn.Close()
			}
		}
	}
}

func (h *hub) clearVoiceLocked(c *client) {
	if c.voiceID == 0 {
		return
	}
	if set := h.voice[c.voiceID]; set != nil {
		delete(set, c)
		if len(set) == 0 {
			delete(h.voice, c.voiceID)
		}
	}
	c.voiceID = 0
}

func (h *hub) setVoice(c *client, channelID int64, muted, deafened bool) {
	h.mu.Lock()
	if set := h.clients[c.userID]; set == nil || !set[c] {
		h.mu.Unlock()
		return
	}
	h.clearVoiceLocked(c)
	c.voiceID = channelID
	c.muted = muted
	c.deafened = deafened
	if channelID != 0 {
		if h.voice[channelID] == nil {
			h.voice[channelID] = map[*client]bool{}
		}
		h.voice[channelID][c] = true
	}
	h.mu.Unlock()
	h.broadcastPresence()
}

func (h *hub) joinVoice(c *client, channelID int64, muted, deafened bool) {
	if channelID != 0 {
		chType, users, err := channelUsers(h.db, channelID)
		if err != nil || (chType != "voice" && chType != "dm") || !slices.Contains(users, c.userID) {
			return
		}
	}
	h.setVoice(c, channelID, muted, deafened)
}

const typingEvery = 2 * time.Second

func (h *hub) typing(c *client, channelID int64) {
	if time.Since(c.typedAt) < typingEvery {
		return
	}
	chType, users, err := channelUsers(h.db, channelID)
	if err != nil || chType == "voice" || !slices.Contains(users, c.userID) {
		return
	}
	h.sendTo(event{Type: "typing", ChannelID: channelID, Username: c.username}, users...)
	c.typedAt = time.Now()
}

func (h *hub) online(userID int64) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients[userID]) > 0
}

func (h *hub) users() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	seen := map[string]bool{}
	users := []string{}
	for _, set := range h.clients {
		for c := range set {
			if !seen[c.username] {
				seen[c.username] = true
				users = append(users, c.username)
			}
			break
		}
	}
	return users
}

func (h *hub) broadcast(ev event) {
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	var dropped []*client
	h.mu.Lock()
	for _, set := range h.clients {
		for c := range set {
			h.enqueueLocked(c, data, &dropped)
		}
	}
	h.mu.Unlock()
	h.closeDropped(dropped)
}

func (h *hub) sendTo(ev event, userIDs ...int64) {
	if len(userIDs) == 0 {
		return
	}
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	var dropped []*client
	seen := make(map[int64]bool, len(userIDs))
	h.mu.Lock()
	for _, uid := range userIDs {
		if seen[uid] {
			continue
		}
		seen[uid] = true
		for c := range h.clients[uid] {
			h.enqueueLocked(c, data, &dropped)
		}
	}
	h.mu.Unlock()
	h.closeDropped(dropped)
}

func (h *hub) sendClient(c *client, ev event) {
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	var dropped []*client
	h.mu.Lock()
	if set, ok := h.clients[c.userID]; ok && set[c] {
		h.enqueueLocked(c, data, &dropped)
	}
	h.mu.Unlock()
	h.closeDropped(dropped)
}

func (h *hub) syncInactive(now time.Time) (int64, error) {
	cutoff := now.Add(-inactivityTTL).Unix()
	rows, err := h.db.Query(
		`SELECT id, pass_hash FROM users
		 WHERE inactive = 0 AND last_login_at > 0 AND last_login_at <= ?`,
		cutoff,
	)
	if err != nil {
		return 0, err
	}
	type candidate struct {
		id    int64
		isBot bool
	}
	var candidates []candidate
	for rows.Next() {
		var id int64
		var passHash string
		if err := rows.Scan(&id, &passHash); err != nil {
			rows.Close()
			return 0, err
		}
		candidates = append(candidates, candidate{id: id, isBot: passHash == ""})
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()
	if len(candidates) == 0 {
		return 0, nil
	}
	nowUnix := now.Unix()
	var marked int64
	for _, c := range candidates {
		if h.online(c.id) {
			if c.isBot {
				_, _ = h.db.Exec(`UPDATE users SET last_login_at = ? WHERE id = ? AND pass_hash = ''`, nowUnix, c.id)
			}
			continue
		}
		tx, err := h.db.Begin()
		if err != nil {
			return marked, err
		}
		res, err := tx.Exec(
			`UPDATE users SET inactive = 1 WHERE id = ? AND inactive = 0 AND last_login_at > 0 AND last_login_at <= ?`,
			c.id, cutoff,
		)
		if err != nil {
			tx.Rollback()
			return marked, err
		}
		n, _ := res.RowsAffected()
		if n > 0 {
			if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id = ?`, c.id); err != nil {
				tx.Rollback()
				return marked, err
			}
		}
		if err := tx.Commit(); err != nil {
			return marked, err
		}
		marked += n
	}
	return marked, nil
}

func (h *hub) roster() []userSummary {
	rows, err := h.db.Query(`SELECT id, username, status, avatar, inactive FROM users ORDER BY username`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	users := []userSummary{}
	for rows.Next() {
		var u userSummary
		var avatar string
		var inactive int
		if err := rows.Scan(&u.ID, &u.Username, &u.Status, &avatar, &inactive); err != nil {
			return users
		}
		u.Avatar = avatarURL(avatar)
		u.Inactive = inactive != 0
		users = append(users, u)
	}
	return users
}

func (h *hub) voiceOccupied(channelID int64) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.voice[channelID]) > 0
}

func (h *hub) voiceUsers() map[string][]VoiceOccupant {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := map[string][]VoiceOccupant{}
	for channelID, set := range h.voice {
		byName := map[string]*VoiceOccupant{}
		for c := range set {
			o := byName[c.username]
			if o == nil {
				o = &VoiceOccupant{Name: c.username, Muted: true, Deafened: true}
				byName[c.username] = o
			}
			o.Muted = o.Muted && c.muted
			o.Deafened = o.Deafened && c.deafened
		}
		names := make([]string, 0, len(byName))
		for name := range byName {
			names = append(names, name)
		}
		sort.Strings(names)
		occupants := make([]VoiceOccupant, 0, len(names))
		for _, name := range names {
			occupants = append(occupants, *byName[name])
		}
		out[strconv.FormatInt(channelID, 10)] = occupants
	}
	return out
}

func (h *hub) broadcastPresence() {
	_, _ = h.syncInactive(time.Now())
	h.broadcast(event{
		Type:   "presence",
		Users:  h.users(),
		Roster: h.roster(),
		Voice:  h.voiceUsers(),
		Build:  h.buildID(),
	})
}

func checkOrigin(r *http.Request) bool {
	if r.Header.Get("Authorization") != "" {
		return true
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	host := r.Host
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return u.Hostname() == host
}

var upgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 1024,
	CheckOrigin:     checkOrigin,
}

func (s *Server) handleWS(c *gin.Context) {
	user := c.MustGet("user").(User)
	sessionID, hasSession := s.requestSession(c)
	conn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		return
	}
	cl := &client{hub: s.hub, userID: user.ID, sessionID: sessionID, username: user.Username, conn: conn, send: make(chan []byte, 64)}
	s.hub.register(cl)
	if hasSession {
		if _, ok := s.sessionUser(sessionID); !ok {
			conn.Close()
		}
	}
	go cl.writePump()
	cl.readPump()
}

const (
	writeWait  = 10 * time.Second
	pongWait   = 30 * time.Second
	pingPeriod = (pongWait * 9) / 10
)

func (c *client) readPump() {
	defer c.hub.unregister(c)
	c.conn.SetReadLimit(4096)
	c.conn.SetReadDeadline(time.Now().Add(pongWait))
	c.conn.SetPongHandler(func(string) error {
		c.conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})
	for {
		_, msg, err := c.conn.ReadMessage()
		if err != nil {
			return
		}
		c.conn.SetReadDeadline(time.Now().Add(pongWait))
		var in wsIn
		if json.Unmarshal(msg, &in) != nil {
			continue
		}
		switch in.Type {
		case "voice":
			c.hub.joinVoice(c, in.ChannelID, in.Muted, in.Deafened)
		case "typing":
			c.hub.typing(c, in.ChannelID)
		case "ping":
			c.hub.sendClient(c, event{Type: "pong", Build: c.hub.buildID()})
		}
	}
}

func (c *client) writePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		c.hub.unregister(c)
	}()
	for {
		select {
		case data, ok := <-c.send:
			c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				c.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}
			if err := c.conn.WriteMessage(websocket.TextMessage, data); err != nil {
				return
			}
		case <-ticker.C:
			c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}
