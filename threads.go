package main

import (
	"database/sql"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

const maxThreadUsers = 3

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
	c.JSON(http.StatusOK, gin.H{"root": rootSlice[0], "replies": replies})
}
