package main

import (
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
)

func (s *Server) notifyGroup(channelID int64) {
	_, users, err := channelUsers(s.db, channelID)
	if err != nil {
		return
	}
	var topic string
	_ = s.db.QueryRow(`SELECT topic FROM channels WHERE id = ?`, channelID).Scan(&topic)
	names := s.usernames()
	for _, id := range users {
		ch := chatFor(Channel{ID: channelID, Type: "group", Topic: topic}, users, id, names)
		s.hub.sendTo(event{Type: "channel", Channel: &ch}, id)
	}
}

type createGroupRequest struct {
	UserIDs []int64 `json:"userIds"`
}

func (s *Server) handleCreateGroup(c *gin.Context) {
	var req createGroupRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	user := c.MustGet("user").(User)
	names := s.usernames()
	members := []int64{user.ID}
	for _, id := range req.UserIDs {
		if names[id] == "" {
			c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
			return
		}
		if !slices.Contains(members, id) {
			members = append(members, id)
		}
	}
	if len(members) < 3 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "a group chat needs two or more other users"})
		return
	}
	tx, err := s.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	defer tx.Rollback()
	res, err := tx.Exec(
		`INSERT INTO channels (type, name, position, created_at) VALUES ('group', ?, 0, ?)`,
		randToken(), time.Now().Unix(),
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	id, _ := res.LastInsertId()
	for _, member := range members {
		if _, err := tx.Exec(`INSERT INTO members (channel_id, user_id) VALUES (?, ?)`, id, member); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
	}
	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.notifyGroup(id)
	slices.Sort(members)
	c.JSON(http.StatusOK, chatFor(Channel{ID: id, Type: "group"}, members, user.ID, names))
}

func (s *Server) checkGroupMember(c *gin.Context, userID int64) (int64, bool) {
	channelID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad channel"})
		return 0, false
	}
	if !s.checkTextOrDM(c, channelID, userID) {
		return 0, false
	}
	if chType, _, _ := channelUsers(s.db, channelID); chType != "group" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "not a group chat"})
		return 0, false
	}
	return channelID, true
}

type addMemberRequest struct {
	UserID int64 `json:"userId"`
}

func (s *Server) handleAddMember(c *gin.Context) {
	var req addMemberRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request"})
		return
	}
	channelID, ok := s.checkGroupMember(c, c.MustGet("user").(User).ID)
	if !ok {
		return
	}
	if s.usernames()[req.UserID] == "" {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	if _, err := s.db.Exec(`INSERT INTO members (channel_id, user_id) VALUES (?, ?)`, channelID, req.UserID); err != nil {
		c.JSON(http.StatusConflict, gin.H{"error": "already a member"})
		return
	}
	if _, err := s.db.Exec(
		`INSERT OR REPLACE INTO read_state (user_id, channel_id, last_read_message_id, updated_at)
		 VALUES (?, ?, (SELECT COALESCE(MAX(id), 0) FROM messages WHERE channel_id = ? AND thread_root_id IS NULL), ?)`,
		req.UserID, channelID, channelID, time.Now().Unix(),
	); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.notifyGroup(channelID)
	c.Status(http.StatusNoContent)
}

func (s *Server) handleLeaveGroup(c *gin.Context) {
	user := c.MustGet("user").(User)
	channelID, ok := s.checkGroupMember(c, user.ID)
	if !ok {
		return
	}
	media, err := linkedMedia(s.db, `channel_id = ?`, channelID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	for _, query := range []string{
		`DELETE FROM members WHERE channel_id = ?1 AND user_id = ?2`,
		`DELETE FROM read_state WHERE channel_id = ?1 AND user_id = ?2`,
		`DELETE FROM thread_read_state WHERE user_id = ?2 AND thread_root_id IN (SELECT id FROM messages WHERE channel_id = ?1)`,
		`DELETE FROM channel_prefs WHERE channel_id = ?1 AND user_id = ?2`,
		`DELETE FROM mentions WHERE user_id = ?2 AND message_id IN (SELECT id FROM messages WHERE channel_id = ?1)`,
		`DELETE FROM messages WHERE channel_id = ?1 AND NOT EXISTS (SELECT 1 FROM members WHERE channel_id = ?1)`,
		`DELETE FROM channels WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM members WHERE channel_id = ?1)`,
	} {
		if _, err := s.db.Exec(query, channelID, user.ID); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
	}
	s.removeOrphanedMedia(media)
	s.hub.sendTo(event{Type: "channel_delete", ChannelID: channelID}, user.ID)
	s.notifyGroup(channelID)
	c.Status(http.StatusNoContent)
}
