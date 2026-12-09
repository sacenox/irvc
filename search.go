package main

import (
	"database/sql"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
)

const (
	searchPage          = 50
	maxSearchQueryRunes = 500
)

type SearchResult struct {
	Message Message `json:"message"`
	Channel Channel `json:"channel"`
}

type searchTerm struct {
	text   string
	quoted bool
}

func parseSearchTerms(raw string) []searchTerm {
	var terms []searchTerm
	runes := []rune(raw)
	n := len(runes)
	i := 0
	for i < n {
		for i < n && unicode.IsSpace(runes[i]) {
			i++
		}
		if i >= n {
			break
		}
		if runes[i] == '"' {
			i++
			start := i
			for i < n && runes[i] != '"' {
				i++
			}
			text := strings.TrimSpace(string(runes[start:i]))
			if i < n && runes[i] == '"' {
				i++
			}
			if text != "" {
				terms = append(terms, searchTerm{text: text, quoted: true})
			}
			continue
		}
		start := i
		for i < n && !unicode.IsSpace(runes[i]) && runes[i] != '"' {
			i++
		}
		if text := string(runes[start:i]); text != "" {
			terms = append(terms, searchTerm{text: text})
		}
	}
	return terms
}

func hasTokenRune(s string) bool {
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return true
		}
	}
	return false
}

func hasSpecialRune(s string) bool {
	for _, r := range s {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) && !unicode.IsSpace(r) {
			return true
		}
	}
	return false
}

func buildSearchQuery(raw string) (string, []string) {
	terms := parseSearchTerms(raw)
	var ftsParts []string
	var substrs []string
	for _, t := range terms {
		if hasTokenRune(t.text) {
			escaped := strings.ReplaceAll(t.text, `"`, `""`)
			if t.quoted {
				ftsParts = append(ftsParts, `"`+escaped+`"`)
			} else {
				ftsParts = append(ftsParts, `"`+escaped+`"*`)
			}
			if hasSpecialRune(t.text) {
				substrs = append(substrs, t.text)
			}
		} else {
			substrs = append(substrs, t.text)
		}
	}
	return strings.Join(ftsParts, " "), substrs
}

func (s *Server) accessibleChannels(userID int64) (map[int64]Channel, []int64, error) {
	rows, err := s.db.Query(
		`SELECT c.id, c.type, c.name, c.topic, c.position, c.permanent
		 FROM channels c
		 WHERE c.type = 'text'
		    OR c.type = 'dm'
		    OR (c.type = 'group' AND EXISTS (
		        SELECT 1 FROM members mb WHERE mb.channel_id = c.id AND mb.user_id = ?
		    ))
		 ORDER BY c.id`,
		userID,
	)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	all := []Channel{}
	for rows.Next() {
		var ch Channel
		if err := rows.Scan(&ch.ID, &ch.Type, &ch.Name, &ch.Topic, &ch.Position, &ch.Permanent); err != nil {
			return nil, nil, err
		}
		all = append(all, ch)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	rows.Close()

	names := s.usernames()
	byID := make(map[int64]Channel, len(all))
	ids := make([]int64, 0, len(all))
	for _, ch := range all {
		switch ch.Type {
		case "dm":
			u1, u2, ok := parseDM(ch.Name)
			if !ok || (u1 != userID && u2 != userID) {
				continue
			}
			ch = chatFor(ch, []int64{u1, u2}, userID, names)
		case "group":
			_, users, err := channelUsers(s.db, ch.ID)
			if err != nil || !slices.Contains(users, userID) {
				continue
			}
			ch = chatFor(ch, users, userID, names)
		}
		byID[ch.ID] = ch
		ids = append(ids, ch.ID)
	}
	return byID, ids, nil
}

func (s *Server) handleSearch(c *gin.Context) {
	user := c.MustGet("user").(User)
	rawQuery := strings.TrimSpace(strings.ReplaceAll(c.Query("q"), "\x00", ""))
	if utf8.RuneCountInString(rawQuery) > maxSearchQueryRunes {
		c.JSON(http.StatusBadRequest, gin.H{"error": "query too long"})
		return
	}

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

	authorName := strings.TrimPrefix(strings.TrimSpace(c.Query("author")), "@")
	var authorID int64
	if authorName != "" {
		err := s.db.QueryRow(`SELECT id FROM users WHERE LOWER(username) = LOWER(?)`, authorName).Scan(&authorID)
		if err == sql.ErrNoRows {
			c.JSON(http.StatusOK, gin.H{"results": []SearchResult{}, "hasMore": false})
			return
		}
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
			return
		}
	}

	ftsQuery, substrs := buildSearchQuery(rawQuery)
	if ftsQuery == "" && len(substrs) == 0 && channelFilter == 0 && authorID == 0 {
		c.JSON(http.StatusOK, gin.H{"results": []SearchResult{}, "hasMore": false})
		return
	}

	before, _ := strconv.ParseInt(c.Query("before"), 10, 64)
	if before <= 0 {
		before = math.MaxInt64
	}

	byID, accessibleIDs, err := s.accessibleChannels(user.ID)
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
		c.JSON(http.StatusOK, gin.H{"results": []SearchResult{}, "hasMore": false})
		return
	}

	var qb strings.Builder
	var args []any
	qb.WriteString(messageSelect)
	if ftsQuery != "" {
		qb.WriteString(` FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid JOIN users u ON u.id = m.user_id WHERE messages_fts MATCH ?`)
		args = append(args, ftsQuery)
	} else {
		qb.WriteString(` FROM messages m JOIN users u ON u.id = m.user_id WHERE 1=1`)
	}

	qb.WriteString(` AND m.channel_id IN (`)
	for i, id := range targetIDs {
		if i > 0 {
			qb.WriteByte(',')
		}
		qb.WriteByte('?')
		args = append(args, id)
	}
	qb.WriteString(`) AND m.id < ?`)
	args = append(args, before)

	if authorID > 0 {
		qb.WriteString(` AND m.user_id = ?`)
		args = append(args, authorID)
	}
	for _, sub := range substrs {
		qb.WriteString(` AND INSTR(LOWER(m.body), LOWER(?)) > 0`)
		args = append(args, sub)
	}
	qb.WriteString(` ORDER BY m.id DESC LIMIT ?`)
	args = append(args, searchPage+1)

	rows, err := s.db.Query(qb.String(), args...)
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

	hasMore := len(messages) > searchPage
	if hasMore {
		messages = messages[:searchPage]
	}
	s.attachThreadSummaries(messages)

	results := make([]SearchResult, 0, len(messages))
	for _, m := range messages {
		results = append(results, SearchResult{
			Message: m,
			Channel: byID[m.ChannelID],
		})
	}
	c.JSON(http.StatusOK, gin.H{"results": results, "hasMore": hasMore})
}
