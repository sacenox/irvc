package main

import (
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

type Mention struct {
	Message Message `json:"message"`
	Channel Channel `json:"channel"`
	Kind    string  `json:"kind"`
	Unread  bool    `json:"unread"`
}

type mentionCount struct {
	ChannelID int64  `json:"channelId"`
	Kind      string `json:"kind"`
	Count     int    `json:"count"`
}

var mentionPattern = regexp.MustCompile(`(?:^|[^\w-])@([\w-]+)`)

func (s *Server) mentionKinds(m Message) map[int64]string {
	kinds := map[int64]string{}
	if strings.HasPrefix(m.Body, "/me ") {
		return kinds
	}
	words := map[string]bool{}
	for _, match := range mentionPattern.FindAllStringSubmatch(m.Body, -1) {
		words[strings.ToLower(match[1])] = true
	}
	if len(words) == 0 {
		return kinds
	}
	_, users, err := channelUsers(s.db, m.ChannelID)
	if err != nil {
		return kinds
	}
	names := s.usernames()
	for _, id := range users {
		name := strings.ToLower(names[id])
		switch {
		case id == m.UserID:
		case words[name] && name != "everyone" && name != "here":
			kinds[id] = "direct"
		case words["everyone"]:
			kinds[id] = "everyone"
		case words["here"] && s.hub.online(id):
			kinds[id] = "here"
		}
	}
	return kinds
}

func (s *Server) mentionedUsers(msgID int64) ([]int64, error) {
	rows, err := s.db.Query(`SELECT user_id FROM mentions WHERE message_id = ?`, msgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	users := []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		users = append(users, id)
	}
	return users, rows.Err()
}

func (s *Server) recordMentions(m Message) error {
	changed, err := s.mentionedUsers(m.ID)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM mentions WHERE message_id = ?`, m.ID); err != nil {
		return err
	}
	for id, kind := range s.mentionKinds(m) {
		if _, err := tx.Exec(`INSERT INTO mentions (message_id, user_id, kind) VALUES (?, ?, ?)`, m.ID, id, kind); err != nil {
			return err
		}
		changed = append(changed, id)
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.hub.sendTo(event{Type: "mentions"}, changed...)
	return nil
}

const mentionUnread = `m.id > COALESCE((SELECT r.last_read_message_id FROM read_state r
	WHERE r.user_id = n.user_id AND r.channel_id = m.channel_id), 0)`

const mentionUnmuted = `NOT EXISTS (SELECT 1 FROM channel_prefs p
	WHERE p.user_id = n.user_id AND p.channel_id = m.channel_id
	AND ((n.kind = 'everyone' AND p.mute_everyone) OR (n.kind = 'here' AND p.mute_here)))`

func (s *Server) handleMentions(c *gin.Context) {
	user := c.MustGet("user").(User)
	before, _ := strconv.ParseInt(c.Query("before"), 10, 64)
	if before <= 0 {
		before = math.MaxInt64
	}
	mentions, err := s.mentionPage(user.ID, before)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	unread, err := s.unreadMentions(user.ID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	hasMore := len(mentions) > messagePage
	if hasMore {
		mentions = mentions[:messagePage]
	}
	names := s.usernames()
	for i, n := range mentions {
		if n.Channel.Type == "dm" || n.Channel.Type == "group" {
			_, users, err := channelUsers(s.db, n.Channel.ID)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
				return
			}
			mentions[i].Channel = chatFor(n.Channel, users, user.ID, names)
		}
	}
	c.JSON(http.StatusOK, gin.H{"mentions": mentions, "hasMore": hasMore, "unread": unread})
}

func (s *Server) mentionPage(userID, before int64) ([]Mention, error) {
	rows, err := s.db.Query(
		`SELECT m.id, m.channel_id, m.user_id, u.username, m.body, m.created_at, COALESCE(m.edited_at, 0),
		        c.type, c.name, c.position, c.permanent, n.kind, `+mentionUnread+`
		 FROM mentions n
		 JOIN messages m ON m.id = n.message_id
		 JOIN users u ON u.id = m.user_id
		 JOIN channels c ON c.id = m.channel_id
		 WHERE n.user_id = ? AND n.message_id < ? ORDER BY n.message_id DESC LIMIT ?`,
		userID, before, messagePage+1,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	mentions := []Mention{}
	for rows.Next() {
		var n Mention
		m, ch := &n.Message, &n.Channel
		if err := rows.Scan(
			&m.ID, &m.ChannelID, &m.UserID, &m.Username, &m.Body, &m.CreatedAt, &m.EditedAt,
			&ch.Type, &ch.Name, &ch.Position, &ch.Permanent, &n.Kind, &n.Unread,
		); err != nil {
			return nil, err
		}
		ch.ID = m.ChannelID
		mentions = append(mentions, n)
	}
	return mentions, rows.Err()
}

func (s *Server) unreadMentions(userID int64) ([]mentionCount, error) {
	rows, err := s.db.Query(
		`SELECT m.channel_id, n.kind, COUNT(*)
		 FROM mentions n JOIN messages m ON m.id = n.message_id
		 WHERE n.user_id = ? AND `+mentionUnread+` AND `+mentionUnmuted+`
		 GROUP BY m.channel_id, n.kind`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := []mentionCount{}
	for rows.Next() {
		var n mentionCount
		if err := rows.Scan(&n.ChannelID, &n.Kind, &n.Count); err != nil {
			return nil, err
		}
		counts = append(counts, n)
	}
	return counts, rows.Err()
}
