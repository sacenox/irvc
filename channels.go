package main

import (
	"database/sql"
	"fmt"
	"log"
	"math"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
)

func dmName(u1, u2 int64) string {
	if u1 > u2 {
		u1, u2 = u2, u1
	}
	return fmt.Sprintf("u:%d:%d", u1, u2)
}

func parseDM(name string) (int64, int64, bool) {
	var u1, u2 int64
	if _, err := fmt.Sscanf(name, "u:%d:%d", &u1, &u2); err != nil {
		return 0, 0, false
	}
	return u1, u2, true
}

func channelUsers(db *sql.DB, channelID int64) (string, []int64, error) {
	var chType, name string
	if err := db.QueryRow(`SELECT type, name FROM channels WHERE id = ?`, channelID).Scan(&chType, &name); err != nil {
		return "", nil, err
	}
	if chType == "dm" {
		u1, u2, _ := parseDM(name)
		return chType, []int64{u1, u2}, nil
	}
	query, args := `SELECT id FROM users ORDER BY id`, []any{}
	if chType == "group" {
		query, args = `SELECT user_id FROM members WHERE channel_id = ? ORDER BY user_id`, []any{channelID}
	}
	rows, err := db.Query(query, args...)
	if err != nil {
		return "", nil, err
	}
	defer rows.Close()
	users := []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return "", nil, err
		}
		users = append(users, id)
	}
	return chType, users, rows.Err()
}

func (s *Server) notifyChannel(channelID int64, ev event) {
	if _, users, err := channelUsers(s.db, channelID); err == nil {
		s.hub.sendTo(ev, users...)
	}
}

func (s *Server) usernames() map[int64]string {
	names := map[int64]string{}
	for _, u := range s.hub.roster() {
		names[u.ID] = u.Username
	}
	return names
}

func chatFor(ch Channel, users []int64, viewer int64, names map[int64]string) Channel {
	others := []string{}
	for _, id := range users {
		if id != viewer && names[id] != "" {
			others = append(others, names[id])
		}
	}
	sort.Strings(others)
	ch.Name = strings.Join(others, ", ")
	if ch.Name == "" {
		ch.Name = names[viewer]
	}
	if ch.Type == "group" {
		ch.Members = users
	}
	return ch
}

func validChannelName(name string) bool {
	if len(name) < 1 || len(name) > 32 {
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

func (s *Server) handleChannels(c *gin.Context) {
	user := c.MustGet("user").(User)
	rows, err := s.db.Query(
		`SELECT c.id, c.type, c.name, c.topic, c.position, c.permanent,
		        (SELECT COUNT(*) FROM messages m
		         WHERE m.channel_id = c.id AND m.thread_root_id IS NULL AND m.user_id != ?
		           AND m.id > COALESCE((SELECT r.last_read_message_id FROM read_state r
		                                WHERE r.user_id = ? AND r.channel_id = c.id), 0))
		 FROM channels c ORDER BY c.position, c.id`,
		user.ID, user.ID,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer rows.Close()
	all := []Channel{}
	for rows.Next() {
		var ch Channel
		if err := rows.Scan(&ch.ID, &ch.Type, &ch.Name, &ch.Topic, &ch.Position, &ch.Permanent, &ch.Unread); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
		all = append(all, ch)
	}
	rows.Close()
	names := s.usernames()
	channels := []Channel{}
	for _, ch := range all {
		_, users, err := channelUsers(s.db, ch.ID)
		if err != nil || !slices.Contains(users, user.ID) {
			continue
		}
		if ch.Type == "dm" || ch.Type == "group" {
			ch = chatFor(ch, users, user.ID, names)
		}
		channels = append(channels, ch)
	}
	c.JSON(http.StatusOK, channels)
}

func (s *Server) handleMarkRead(c *gin.Context) {
	channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkTextOrDM(c, channelID, user.ID) {
		return
	}
	var lastID int64
	if err := s.db.QueryRow(
		`SELECT COALESCE(MAX(id), 0) FROM messages WHERE channel_id = ?`, channelID,
	).Scan(&lastID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if err := s.advanceRead(user.ID, channelID, lastID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) advanceRead(userID, channelID, msgID int64) error {
	if msgID == 0 {
		return nil
	}
	res, err := s.db.Exec(
		`INSERT INTO read_state (user_id, channel_id, last_read_message_id, updated_at)
		 VALUES (?, ?, ?, ?)
		 ON CONFLICT(user_id, channel_id) DO UPDATE SET
		   last_read_message_id = excluded.last_read_message_id,
		   updated_at = excluded.updated_at
		 WHERE excluded.last_read_message_id > read_state.last_read_message_id`,
		userID, channelID, msgID, time.Now().Unix(),
	)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil || n == 0 {
		return err
	}
	s.hub.sendTo(event{Type: "read_state", ChannelID: channelID, LastReadMessageID: msgID}, userID)
	return nil
}

type createChannelRequest struct {
	Type string `json:"type"`
	Name string `json:"name"`
}

func (s *Server) handleCreateChannel(c *gin.Context) {
	var req createChannelRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	if req.Type != "text" && req.Type != "voice" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid channel type"})
		return
	}
	name := strings.TrimSpace(req.Name)
	if !validChannelName(name) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid channel name"})
		return
	}
	var pos int
	if err := s.db.QueryRow(
		`SELECT COALESCE(MAX(position), 0) + 1 FROM channels WHERE type = ?`, req.Type,
	).Scan(&pos); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	res, err := s.db.Exec(
		`INSERT INTO channels (type, name, position, created_at) VALUES (?, ?, ?, ?)`,
		req.Type, name, pos, time.Now().Unix(),
	)
	if err != nil {
		c.JSON(http.StatusConflict, gin.H{"error": "channel already exists"})
		return
	}
	id, _ := res.LastInsertId()
	ch := Channel{ID: id, Type: req.Type, Name: name, Position: pos}
	s.hub.broadcast(event{Type: "channel", Channel: &ch})
	c.JSON(http.StatusOK, ch)
}

const maxTopicRunes = 256

type topicRequest struct {
	Topic string `json:"topic"`
}

func (s *Server) handleSetTopic(c *gin.Context) {
	channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
		return
	}
	var req topicRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	topic := normalizeSingleLine(req.Topic)
	if utf8.RuneCountInString(topic) > maxTopicRunes {
		c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("topic too long (max %d chars)", maxTopicRunes)})
		return
	}
	user := c.MustGet("user").(User)
	chType, users, err := channelUsers(s.db, channelID)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "channel not found"})
		return
	}
	if chType != "text" && chType != "group" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "cannot set topic on this channel"})
		return
	}
	if !slices.Contains(users, user.ID) {
		c.JSON(http.StatusForbidden, gin.H{"error": "not a member"})
		return
	}
	if _, err := s.db.Exec(`UPDATE channels SET topic = ? WHERE id = ?`, topic, channelID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	var ch Channel
	err = s.db.QueryRow(
		`SELECT id, type, name, topic, position, permanent FROM channels WHERE id = ?`, channelID,
	).Scan(&ch.ID, &ch.Type, &ch.Name, &ch.Topic, &ch.Position, &ch.Permanent)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if ch.Type == "group" {
		s.notifyGroup(channelID)
		ch = chatFor(ch, users, user.ID, s.usernames())
	} else {
		s.hub.broadcast(event{Type: "channel", Channel: &ch})
	}
	c.JSON(http.StatusOK, ch)
}

func (s *Server) handleDeleteChannel(c *gin.Context) {
	channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
		return
	}
	var ch Channel
	err = s.db.QueryRow(
		`SELECT id, type, name, position, permanent FROM channels WHERE id = ?`, channelID,
	).Scan(&ch.ID, &ch.Type, &ch.Name, &ch.Position, &ch.Permanent)
	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, gin.H{"error": "channel not found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if ch.Type != "text" && ch.Type != "voice" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "not a channel"})
		return
	}
	if ch.Permanent {
		c.JSON(http.StatusForbidden, gin.H{"error": "channel is permanent"})
		return
	}
	if ch.Type == "voice" && s.hub.voiceOccupied(channelID) {
		c.JSON(http.StatusConflict, gin.H{"error": "channel is not empty"})
		return
	}
	media, err := linkedMedia(s.db, `channel_id = ?`, channelID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := s.db.Exec(`DELETE FROM messages WHERE channel_id = ?`, channelID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := s.db.Exec(`DELETE FROM channels WHERE id = ?`, channelID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.removeOrphanedMedia(media)
	s.hub.broadcast(event{Type: "channel_delete", ChannelID: channelID})
	c.Status(http.StatusNoContent)
}

func (s *Server) handleOpenDM(c *gin.Context) {
	peerID, err := strconv.ParseInt(c.Param("userId"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad user"})
		return
	}
	user := c.MustGet("user").(User)
	var peerName string
	if err := s.db.QueryRow(`SELECT username FROM users WHERE id = ?`, peerID).Scan(&peerName); err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	name := dmName(user.ID, peerID)
	s.db.Exec(
		`INSERT OR IGNORE INTO channels (type, name, position, created_at) VALUES ('dm', ?, 0, ?)`,
		name, time.Now().Unix(),
	)
	var ch Channel
	if err := s.db.QueryRow(`SELECT id, type, position FROM channels WHERE type = 'dm' AND name = ?`, name).Scan(&ch.ID, &ch.Type, &ch.Position); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	ch.Name = peerName
	c.JSON(http.StatusOK, ch)
}

func (s *Server) handleRing(ringing bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
			return
		}
		user := c.MustGet("user").(User)
		chType, users, err := channelUsers(s.db, channelID)
		if err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "channel not found"})
			return
		}
		if !slices.Contains(users, user.ID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "forbidden"})
			return
		}
		if chType != "dm" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "not a dm"})
			return
		}
		ev := event{Type: "ring_end", ChannelID: channelID}
		if ringing {
			ev.Type = "ring"
		}
		for _, id := range users {
			if id != user.ID {
				s.hub.sendTo(ev, id)
			}
		}
		c.Status(http.StatusNoContent)
	}
}

func (s *Server) checkTextOrDM(c *gin.Context, channelID, userID int64) bool {
	chType, users, err := channelUsers(s.db, channelID)
	switch {
	case err == sql.ErrNoRows:
		c.JSON(http.StatusNotFound, gin.H{"error": "channel not found"})
	case err != nil:
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
	case !slices.Contains(users, userID):
		c.JSON(http.StatusForbidden, gin.H{"error": "forbidden"})
	case chType == "voice":
		c.JSON(http.StatusBadRequest, gin.H{"error": "not a text channel"})
	default:
		return true
	}
	return false
}

func (s *Server) checkOwnMessage(c *gin.Context, msgID, userID int64) bool {
	var channelID int64
	err := s.db.QueryRow(`SELECT channel_id FROM messages WHERE id = ? AND user_id = ?`, msgID, userID).Scan(&channelID)
	switch {
	case err == sql.ErrNoRows:
		c.JSON(http.StatusNotFound, gin.H{"error": "message not found"})
	case err != nil:
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
	default:
		return s.checkTextOrDM(c, channelID, userID)
	}
	return false
}

const messagePage = 100

func (s *Server) handleMessages(c *gin.Context) {
	channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkTextOrDM(c, channelID, user.ID) {
		return
	}
	if around, _ := strconv.ParseInt(c.Query("around"), 10, 64); around > 0 {
		half := messagePage / 2
		older, hasMore, err := s.queryChannelMessages(channelID, `m.id <= ?`, around, `DESC`, half)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
		slices.Reverse(older)
		newer, hasNewer, err := s.queryChannelMessages(channelID, `m.id > ?`, around, `ASC`, half)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
		messages := append(older, newer...)
		s.attachReactions(messages)
		s.attachReplyRefs(messages)
		s.attachThreadSummaries(messages)
		s.backfillPreviews(messages)
		c.JSON(http.StatusOK, gin.H{"messages": messages, "hasMore": hasMore, "hasNewer": hasNewer})
		return
	}
	if after, _ := strconv.ParseInt(c.Query("after"), 10, 64); after > 0 {
		messages, hasNewer, err := s.queryChannelMessages(channelID, `m.id > ?`, after, `ASC`, messagePage)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
		s.attachReactions(messages)
		s.attachReplyRefs(messages)
		s.attachThreadSummaries(messages)
		s.backfillPreviews(messages)
		c.JSON(http.StatusOK, gin.H{"messages": messages, "hasMore": false, "hasNewer": hasNewer})
		return
	}
	before, _ := strconv.ParseInt(c.Query("before"), 10, 64)
	if before <= 0 {
		before = math.MaxInt64
	}
	messages, hasMore, err := s.queryChannelMessages(channelID, `m.id < ?`, before, `DESC`, messagePage)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	slices.Reverse(messages)
	s.attachReactions(messages)
	s.attachReplyRefs(messages)
	s.attachThreadSummaries(messages)
	s.backfillPreviews(messages)
	c.JSON(http.StatusOK, gin.H{"messages": messages, "hasMore": hasMore})
}

func (s *Server) queryChannelMessages(channelID int64, cmp string, cursor int64, order string, limit int) ([]Message, bool, error) {
	rows, err := s.db.Query(
		messageSelect+`
		 FROM messages m JOIN users u ON u.id = m.user_id
		 WHERE m.channel_id = ? AND m.thread_root_id IS NULL AND `+cmp+` ORDER BY m.id `+order+` LIMIT ?`,
		channelID, cursor, limit+1,
	)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	messages, err := scanMessages(rows)
	if err != nil {
		return nil, false, err
	}
	more := len(messages) > limit
	if more {
		messages = messages[:limit]
	}
	return messages, more, nil
}

func (s *Server) handlePins(c *gin.Context) {
	channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkTextOrDM(c, channelID, user.ID) {
		return
	}
	rows, err := s.db.Query(
		messageSelect+`
		 FROM messages m
		 JOIN users u ON u.id = m.user_id
		 JOIN pins p ON p.message_id = m.id
		 WHERE m.channel_id = ? ORDER BY m.id`,
		channelID,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer rows.Close()
	messages, err := scanMessages(rows)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.attachReactions(messages)
	s.attachReplyRefs(messages)
	s.attachThreadSummaries(messages)
	s.backfillPreviews(messages)
	c.JSON(http.StatusOK, messages)
}

func (s *Server) handlePinMessage(c *gin.Context) {
	msgID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad message"})
		return
	}
	var channelID int64
	if err := s.db.QueryRow(`SELECT channel_id FROM messages WHERE id = ?`, msgID).Scan(&channelID); err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, gin.H{"error": "message not found"})
		} else {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		}
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkTextOrDM(c, channelID, user.ID) {
		return
	}
	m, ok := s.loadMessage(msgID)
	if !ok {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := s.db.Exec(
		`INSERT OR IGNORE INTO pins (message_id, channel_id, pinned_at) VALUES (?, ?, ?)`,
		msgID, channelID, time.Now().Unix(),
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.notifyChannel(channelID, event{Type: "pin", Message: &m})
	c.JSON(http.StatusOK, m)
}

func (s *Server) handleUnpinMessage(c *gin.Context) {
	msgID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad message"})
		return
	}
	var m Message
	if err := s.db.QueryRow(`SELECT channel_id FROM pins WHERE message_id = ?`, msgID).Scan(&m.ChannelID); err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, gin.H{"error": "message not pinned"})
		} else {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		}
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkTextOrDM(c, m.ChannelID, user.ID) {
		return
	}
	if _, err := s.db.Exec(`DELETE FROM pins WHERE message_id = ?`, msgID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	m.ID = msgID
	s.notifyChannel(m.ChannelID, event{Type: "unpin", Message: &m})
	c.Status(http.StatusNoContent)
}

const messageSelect = `SELECT m.id, m.channel_id, m.user_id, u.username, m.body, m.created_at,
	COALESCE(m.edited_at, 0), m.preview, COALESCE(m.reply_to_id, 0), COALESCE(m.thread_root_id, 0)`

func scanMessages(rows *sql.Rows) ([]Message, error) {
	messages := []Message{}
	for rows.Next() {
		var m Message
		var preview sql.NullString
		if err := rows.Scan(&m.ID, &m.ChannelID, &m.UserID, &m.Username, &m.Body, &m.CreatedAt, &m.EditedAt, &preview, &m.ReplyToID, &m.ThreadRootID); err != nil {
			return nil, err
		}
		m.Preview = decodePreview(preview.String)
		messages = append(messages, m)
	}
	return messages, rows.Err()
}

func (s *Server) attachReactions(msgs []Message) {
	if len(msgs) == 0 {
		return
	}
	byID := make(map[int64]*Message, len(msgs))
	lo, hi := msgs[0].ID, msgs[0].ID
	for i := range msgs {
		byID[msgs[i].ID] = &msgs[i]
		lo, hi = min(lo, msgs[i].ID), max(hi, msgs[i].ID)
	}
	rows, err := s.db.Query(
		`SELECT r.message_id, r.reaction, u.username
		 FROM reactions r JOIN users u ON u.id = r.user_id
		 WHERE r.message_id >= ? AND r.message_id <= ?
		 ORDER BY r.rowid`,
		lo, hi,
	)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var mid int64
		var react, uname string
		if rows.Scan(&mid, &react, &uname) == nil {
			if m := byID[mid]; m != nil {
				if m.Reactions == nil {
					m.Reactions = map[string][]string{}
				}
				m.Reactions[react] = append(m.Reactions[react], uname)
			}
		}
	}
}

func (s *Server) messageReactions(msgID int64) map[string][]string {
	rows, err := s.db.Query(
		`SELECT r.reaction, u.username FROM reactions r JOIN users u ON u.id = r.user_id WHERE r.message_id = ? ORDER BY r.rowid`,
		msgID,
	)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out map[string][]string
	for rows.Next() {
		var react, uname string
		if rows.Scan(&react, &uname) == nil {
			if out == nil {
				out = map[string][]string{}
			}
			out[react] = append(out[react], uname)
		}
	}
	return out
}

type sendMessageRequest struct {
	Body         string `json:"body"`
	ReplyToID    int64  `json:"replyToId,omitempty"`
	ThreadRootID int64  `json:"threadRootId,omitempty"`
}

func checkBody(c *gin.Context, body string) bool {
	if body == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid message"})
		return false
	}
	if n := utf8.RuneCountInString(body); n > maxMessageLen {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{
			"error": fmt.Sprintf("message is too long: %d of %d characters", n, maxMessageLen),
		})
		return false
	}
	return true
}

func (s *Server) handleSendMessage(c *gin.Context) {
	channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
		return
	}
	var req sendMessageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	body := strings.TrimSpace(req.Body)
	if !checkBody(c, body) {
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkTextOrDM(c, channelID, user.ID) {
		return
	}
	var rootArg any
	if req.ThreadRootID > 0 {
		if !s.validateThreadRoot(channelID, req.ThreadRootID) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "thread root not found in channel"})
			return
		}
		rootArg = req.ThreadRootID
	}
	var replyToArg any
	if req.ReplyToID > 0 {
		if !s.validateReplyTarget(channelID, req.ThreadRootID, req.ReplyToID) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "reply target not found in channel"})
			return
		}
		replyToArg = req.ReplyToID
	}
	now := time.Now().Unix()
	res, err := s.db.Exec(
		`INSERT INTO messages (channel_id, user_id, body, created_at, reply_to_id, thread_root_id) VALUES (?, ?, ?, ?, ?, ?)`,
		channelID, user.ID, body, now, replyToArg, rootArg,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	id, _ := res.LastInsertId()
	msg := Message{
		ID:           id,
		ChannelID:    channelID,
		UserID:       user.ID,
		Username:     user.Username,
		Body:         body,
		CreatedAt:    now,
		ReplyToID:    req.ReplyToID,
		ReplyTo:      s.loadReplyRef(req.ReplyToID),
		ThreadRootID: req.ThreadRootID,
	}
	if err := s.recordMentions(msg); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.notifyChannel(channelID, event{Type: "message", Message: &msg})
	if req.ThreadRootID == 0 {
		if err := s.advanceRead(user.ID, channelID, id); err != nil {
			log.Printf("advance read state of user %d in channel %d: %v", user.ID, channelID, err)
		}
	}
	s.previews.claim(id)
	go s.refreshPreview(id)
	c.JSON(http.StatusOK, msg)
}

func (s *Server) handleEditMessage(c *gin.Context) {
	msgID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad message"})
		return
	}
	var req sendMessageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	body := strings.TrimSpace(req.Body)
	if !checkBody(c, body) {
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkOwnMessage(c, msgID, user.ID) {
		return
	}
	media, err := linkedMedia(s.db, `id = ?`, msgID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	now := time.Now().Unix()
	var m Message
	err = s.db.QueryRow(
		`UPDATE messages SET body = ?, edited_at = ?
		 WHERE id = ? AND user_id = ?
		 RETURNING id, channel_id, user_id, body, created_at, edited_at, COALESCE(reply_to_id, 0), COALESCE(thread_root_id, 0)`,
		body, now, msgID, user.ID,
	).Scan(&m.ID, &m.ChannelID, &m.UserID, &m.Body, &m.CreatedAt, &m.EditedAt, &m.ReplyToID, &m.ThreadRootID)
	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, gin.H{"error": "message not found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.removeOrphanedMedia(media)
	if err := s.recordMentions(m); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	m.Username = user.Username
	m.ReplyTo = s.loadReplyRef(m.ReplyToID)
	m.Reactions = s.messageReactions(m.ID)
	m.Preview = s.messagePreview(m.ID)
	if m.ThreadRootID == 0 {
		one := []Message{m}
		s.attachThreadSummaries(one)
		m = one[0]
	}
	s.notifyChannel(m.ChannelID, event{Type: "message_edit", Message: &m})
	go s.refreshPreview(m.ID)
	c.JSON(http.StatusOK, m)
}

type reactionRequest struct {
	Reaction string `json:"reaction"`
}

func (s *Server) handleToggleReaction(c *gin.Context) {
	msgID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad message"})
		return
	}
	var req reactionRequest
	if err := c.ShouldBindJSON(&req); err != nil || !s.isValidReaction(req.Reaction) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid reaction"})
		return
	}
	var m Message
	err = s.db.QueryRow(
		`SELECT m.id, m.channel_id, m.user_id, u.username, m.body, m.created_at, COALESCE(m.edited_at, 0), COALESCE(m.reply_to_id, 0), COALESCE(m.thread_root_id, 0)
		 FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?`,
		msgID,
	).Scan(&m.ID, &m.ChannelID, &m.UserID, &m.Username, &m.Body, &m.CreatedAt, &m.EditedAt, &m.ReplyToID, &m.ThreadRootID)
	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, gin.H{"error": "message not found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkTextOrDM(c, m.ChannelID, user.ID) {
		return
	}
	res, err := s.db.Exec(
		`DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND reaction = ?`,
		msgID, user.ID, req.Reaction,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		if _, err := s.db.Exec(
			`INSERT INTO reactions (message_id, user_id, reaction) VALUES (?, ?, ?)`,
			msgID, user.ID, req.Reaction,
		); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
	}
	m.ReplyTo = s.loadReplyRef(m.ReplyToID)
	m.Reactions = s.messageReactions(m.ID)
	m.Preview = s.messagePreview(m.ID)
	if m.ThreadRootID == 0 {
		one := []Message{m}
		s.attachThreadSummaries(one)
		m = one[0]
	}
	s.notifyChannel(m.ChannelID, event{Type: "message_edit", Message: &m})
	c.JSON(http.StatusOK, m)
}

func (s *Server) handleDeleteMessage(c *gin.Context) {
	msgID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad message"})
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkOwnMessage(c, msgID, user.ID) {
		return
	}
	mentioned, err := s.mentionedUsers(msgID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	tx, err := s.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer tx.Rollback()
	media, err := linkedMedia(tx, `id = ?1 OR thread_root_id = ?1`, msgID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if _, err := tx.Exec(`DELETE FROM messages WHERE thread_root_id = ?`, msgID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	var m Message
	err = tx.QueryRow(
		`DELETE FROM messages WHERE id = ? AND user_id = ? RETURNING id, channel_id, COALESCE(thread_root_id, 0)`,
		msgID, user.ID,
	).Scan(&m.ID, &m.ChannelID, &m.ThreadRootID)
	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, gin.H{"error": "message not found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.removeOrphanedMedia(media)
	s.notifyChannel(m.ChannelID, event{Type: "message_delete", Message: &m})
	s.hub.sendTo(event{Type: "mentions"}, mentioned...)
	c.Status(http.StatusNoContent)
}
