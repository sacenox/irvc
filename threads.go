package main

import (
	"database/sql"
	"errors"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

const (
	maxThreadUsers = 3
	threadsPage    = 50
)

type ThreadItem struct {
	Message     Message `json:"message"`
	Channel     Channel `json:"channel"`
	LastReplyID int64   `json:"lastReplyId"`
}

func (s *Server) validateThreadRoot(channelID, rootID int64) bool {
	var targetChannel int64
	var parent sql.NullInt64
	err := s.db.QueryRow(
		`SELECT channel_id, thread_root_id FROM messages WHERE id = ?`,
		rootID,
	).Scan(&targetChannel, &parent)
	return err == nil && targetChannel == channelID && !parent.Valid
}

func (s *Server) attachThreadSummaries(msgs []Message) {
	if len(msgs) == 0 {
		return
	}
	byID := make(map[int64]*Message, len(msgs))
	ids := make([]any, 0, len(msgs))
	for i := range msgs {
		if msgs[i].ThreadRootID > 0 {
			continue
		}
		byID[msgs[i].ID] = &msgs[i]
		ids = append(ids, msgs[i].ID)
	}
	if len(ids) == 0 {
		return
	}
	placeholders := strings.Repeat("?,", len(ids))
	placeholders = placeholders[:len(placeholders)-1]
	rows, err := s.db.Query(
		`SELECT m.thread_root_id, u.username, m.created_at
		 FROM messages m JOIN users u ON u.id = m.user_id
		 WHERE m.thread_root_id IN (`+placeholders+`)
		 ORDER BY m.id DESC`,
		ids...,
	)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var rootID, createdAt int64
		var uname string
		if rows.Scan(&rootID, &uname, &createdAt) != nil {
			continue
		}
		m := byID[rootID]
		if m == nil {
			continue
		}
		m.ThreadCount++
		if createdAt > m.ThreadLastAt {
			m.ThreadLastAt = createdAt
		}
		if len(m.ThreadUsers) < maxThreadUsers && !slices.Contains(m.ThreadUsers, uname) {
			m.ThreadUsers = append(m.ThreadUsers, uname)
		}
	}
}

func (s *Server) handleThread(c *gin.Context) {
	rootID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad message"})
		return
	}
	root, ok := s.loadMessage(rootID)
	if !ok {
		c.JSON(http.StatusNotFound, gin.H{"error": "message not found"})
		return
	}
	if root.ThreadRootID > 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "cannot open thread on a thread reply"})
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkTextOrDM(c, root.ChannelID, user.ID) {
		return
	}
	rows, err := s.db.Query(
		messageSelect+`
		 FROM messages m JOIN users u ON u.id = m.user_id
		 WHERE m.thread_root_id = ? ORDER BY m.id ASC`,
		rootID,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer rows.Close()
	replies, err := scanMessages(rows)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.attachReactions(replies)
	s.attachReplyRefs(replies)
	rootSlice := []Message{root}
	s.attachThreadSummaries(rootSlice)
	s.backfillPreviews(rootSlice)
	s.backfillPreviews(replies)
	c.JSON(http.StatusOK, gin.H{"root": rootSlice[0], "replies": replies})
}

func (s *Server) handleMarkThreadRead(c *gin.Context) {
	rootID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || rootID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad message"})
		return
	}
	requested, ok := decodeOptionalReadRequest(c)
	if !ok {
		return
	}
	var channelID, parentID int64
	err = s.db.QueryRow(
		`SELECT channel_id, COALESCE(thread_root_id, 0) FROM messages WHERE id = ?`,
		rootID,
	).Scan(&channelID, &parentID)
	if err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, gin.H{"error": "message not found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if parentID > 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "cannot mark read on a thread reply"})
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkTextOrDM(c, channelID, user.ID) {
		return
	}
	var target int64
	if requested > 0 {
		var msgChannelID, msgThreadRootID int64
		err := s.db.QueryRow(
			`SELECT channel_id, COALESCE(thread_root_id, 0) FROM messages WHERE id = ?`,
			requested,
		).Scan(&msgChannelID, &msgThreadRootID)
		switch {
		case err == nil:
			if msgChannelID != channelID || msgThreadRootID != rootID {
				c.JSON(http.StatusBadRequest, gin.H{"error": "message not in thread"})
				return
			}
			target = requested
		case errors.Is(err, sql.ErrNoRows):
			if err := s.db.QueryRow(
				`SELECT COALESCE(MAX(id), 0) FROM messages WHERE thread_root_id = ? AND id <= ?`,
				rootID, requested,
			).Scan(&target); err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
				return
			}
		default:
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
	} else {
		if err := s.db.QueryRow(
			`SELECT COALESCE(MAX(id), 0) FROM messages WHERE thread_root_id = ?`,
			rootID,
		).Scan(&target); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
	}
	if err := s.advanceThreadRead(user.ID, channelID, rootID, target); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) handleThreads(c *gin.Context) {
	user := c.MustGet("user").(User)
	var channelFilter int64
	if rawChannel := strings.TrimSpace(c.Query("channel")); rawChannel != "" {
		id, err := strconv.ParseInt(rawChannel, 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
			return
		}
		if !s.checkTextOrDM(c, id, user.ID) {
			return
		}
		channelFilter = id
	}
	s.serveThreads(c, user.ID, channelFilter)
}

func (s *Server) handleChannelThreads(c *gin.Context) {
	user := c.MustGet("user").(User)
	channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || channelID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
		return
	}
	if !s.checkTextOrDM(c, channelID, user.ID) {
		return
	}
	s.serveThreads(c, user.ID, channelID)
}

func (s *Server) serveThreads(c *gin.Context, userID, channelFilter int64) {
	before, _ := strconv.ParseInt(c.Query("before"), 10, 64)
	if before <= 0 {
		before = math.MaxInt64
	}
	byID, accessibleIDs, err := s.accessibleChannels(userID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	var targetIDs []int64
	if channelFilter > 0 {
		if _, ok := byID[channelFilter]; !ok {
			c.JSON(http.StatusForbidden, gin.H{"error": "forbidden"})
			return
		}
		targetIDs = []int64{channelFilter}
	} else {
		targetIDs = accessibleIDs
	}
	if len(targetIDs) == 0 {
		c.JSON(http.StatusOK, gin.H{"threads": []ThreadItem{}, "hasMore": false})
		return
	}

	var qb strings.Builder
	var args []any
	qb.WriteString(messageSelect)
	qb.WriteString(`, MAX(r.id) AS last_reply_id
		 FROM messages r
		 JOIN messages m ON m.id = r.thread_root_id AND m.thread_root_id IS NULL
		 JOIN users u ON u.id = m.user_id
		 WHERE r.thread_root_id IS NOT NULL AND r.channel_id IN (`)
	for i, id := range targetIDs {
		if i > 0 {
			qb.WriteByte(',')
		}
		qb.WriteByte('?')
		args = append(args, id)
	}
	qb.WriteString(`)
		 GROUP BY m.id
		 HAVING MAX(r.id) < ?
		 ORDER BY last_reply_id DESC
		 LIMIT ?`)
	args = append(args, before, threadsPage+1)

	rows, err := s.db.Query(qb.String(), args...)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer rows.Close()

	messages := []Message{}
	lastReplyIDs := []int64{}
	for rows.Next() {
		var m Message
		var preview sql.NullString
		var lastReplyID int64
		if err := rows.Scan(
			&m.ID, &m.ChannelID, &m.UserID, &m.Username, &m.Body, &m.CreatedAt,
			&m.EditedAt, &preview, &m.ReplyToID, &m.ThreadRootID, &lastReplyID,
		); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
		m.Preview = decodePreview(preview.String)
		messages = append(messages, m)
		lastReplyIDs = append(lastReplyIDs, lastReplyID)
	}
	if err := rows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}

	hasMore := len(messages) > threadsPage
	if hasMore {
		messages = messages[:threadsPage]
		lastReplyIDs = lastReplyIDs[:threadsPage]
	}
	s.attachThreadSummaries(messages)
	s.backfillPreviews(messages)

	items := make([]ThreadItem, 0, len(messages))
	for i, m := range messages {
		items = append(items, ThreadItem{
			Message:     m,
			Channel:     byID[m.ChannelID],
			LastReplyID: lastReplyIDs[i],
		})
	}
	c.JSON(http.StatusOK, gin.H{"threads": items, "hasMore": hasMore})
}
