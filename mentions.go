package main

import (
	"database/sql"
	"errors"
	"math"
	"net/http"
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
	ChannelID    int64  `json:"channelId"`
	ThreadRootID int64  `json:"threadRootId,omitempty"`
	Kind         string `json:"kind"`
	Count        int    `json:"count"`
}

func isMentionWordByte(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_' || b == '-'
}

func isAlphaNumByte(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
}

func isSpaceByte(b byte) bool {
	return b == ' ' || b == '\t' || b == '\r' || b == '\n'
}

func stripCodeAndURLs(body string) string {
	lines := strings.Split(body, "\n")
	var out strings.Builder
	out.Grow(len(body))
	var fenceChar byte
	fenceLen := 0
	for li, line := range lines {
		if li > 0 {
			out.WriteByte('\n')
		}
		trimmed := line
		spaces := 0
		for spaces < 3 && spaces < len(trimmed) && trimmed[spaces] == ' ' {
			spaces++
		}
		trimmed = trimmed[spaces:]
		if fenceLen > 0 {
			if len(trimmed) >= fenceLen && trimmed[0] == fenceChar {
				run := 0
				for run < len(trimmed) && trimmed[run] == fenceChar {
					run++
				}
				if run >= fenceLen && strings.TrimSpace(trimmed[run:]) == "" {
					fenceLen = 0
					fenceChar = 0
				}
			}
			continue
		}
		if len(trimmed) >= 3 && (trimmed[0] == '`' || trimmed[0] == '~') {
			ch := trimmed[0]
			run := 0
			for run < len(trimmed) && trimmed[run] == ch {
				run++
			}
			if run >= 3 && (ch == '~' || !strings.ContainsRune(trimmed[run:], '`')) {
				fenceChar = ch
				fenceLen = run
				continue
			}
		}
		out.WriteString(stripLineCodeAndURLs(line))
	}
	return out.String()
}

func stripLineCodeAndURLs(line string) string {
	var out strings.Builder
	out.Grow(len(line))
	n := len(line)
	for i := 0; i < n; {
		if line[i] == '`' {
			run := 0
			for i+run < n && line[i+run] == '`' {
				run++
			}
			closePos := -1
			for j := i + run; j < n; {
				if line[j] == '`' {
					crun := 0
					for j+crun < n && line[j+crun] == '`' {
						crun++
					}
					if crun == run {
						closePos = j + crun
						break
					}
					j += crun
					continue
				}
				j++
			}
			if closePos != -1 {
				out.WriteByte(' ')
				i = closePos
				continue
			}
			out.WriteString(line[i : i+run])
			i += run
			continue
		}
		if (strings.HasPrefix(line[i:], "https://") || strings.HasPrefix(line[i:], "http://")) &&
			(i == 0 || !isAlphaNumByte(line[i-1])) {
			j := i
			for j < n && !isSpaceByte(line[j]) && line[j] != '<' && line[j] != '>' && line[j] != '(' && line[j] != ')' && line[j] != '[' && line[j] != ']' {
				j++
			}
			out.WriteByte(' ')
			i = j
			continue
		}
		out.WriteByte(line[i])
		i++
	}
	return out.String()
}

func hasOpeningUnderscore(text string, limit int) bool {
	lineStart := strings.LastIndexByte(text[:limit], '\n') + 1
	for i := lineStart; i < limit; i++ {
		if text[i] != '_' {
			continue
		}
		runStart := i
		for i < limit && text[i] == '_' {
			i++
		}
		if runStart > lineStart && isAlphaNumByte(text[runStart-1]) {
			continue
		}
		if i < limit && !isSpaceByte(text[i]) {
			return true
		}
	}
	return false
}

func extractMentionWords(body string) map[string]bool {
	words := map[string]bool{}
	cleaned := stripCodeAndURLs(body)
	n := len(cleaned)
	for i := 0; i < n; i++ {
		if cleaned[i] != '@' {
			continue
		}
		leftUnderscores := 0
		j := i - 1
		for j >= 0 && cleaned[j] == '_' {
			leftUnderscores++
			j--
		}
		if j >= 0 && isMentionWordByte(cleaned[j]) {
			continue
		}
		end := i + 1
		for end < n && isMentionWordByte(cleaned[end]) {
			end++
		}
		if end == i+1 {
			continue
		}
		raw := strings.ToLower(cleaned[i+1 : end])
		words[raw] = true
		rightUnderscores := 0
		for k := len(raw) - 1; k >= 0 && raw[k] == '_'; k-- {
			rightUnderscores++
		}
		if rightUnderscores > 0 {
			trim := 0
			if leftUnderscores > 0 {
				trim = min(leftUnderscores, rightUnderscores)
			} else if hasOpeningUnderscore(cleaned, i) {
				trim = rightUnderscores
			}
			if trim > 0 && trim < len(raw) {
				words[raw[:len(raw)-trim]] = true
			}
		}
		i = end - 1
	}
	return words
}

func (s *Server) mentionKinds(m Message) map[int64]string {
	kinds := map[int64]string{}
	if strings.HasPrefix(m.Body, "/me ") {
		return kinds
	}
	words := extractMentionWords(m.Body)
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

func isMentionKindMutedTx(tx *sql.Tx, userID, channelID int64, kind string) (bool, error) {
	if kind != "everyone" && kind != "here" {
		return false, nil
	}
	var muteEveryone, muteHere int
	err := tx.QueryRow(
		`SELECT mute_everyone, mute_here FROM channel_prefs WHERE user_id = ? AND channel_id = ?`,
		userID, channelID,
	).Scan(&muteEveryone, &muteHere)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return (kind == "everyone" && muteEveryone != 0) || (kind == "here" && muteHere != 0), nil
}

func recordMentionsTx(tx *sql.Tx, channelID, msgID int64, newKinds map[int64]string) ([]int64, error) {
	rows, err := tx.Query(`SELECT user_id, kind, unread FROM mentions WHERE message_id = ?`, msgID)
	if err != nil {
		return nil, err
	}
	type prevMention struct {
		kind   string
		unread int
	}
	existing := map[int64]prevMention{}
	for rows.Next() {
		var uid int64
		var p prevMention
		if err := rows.Scan(&uid, &p.kind, &p.unread); err != nil {
			rows.Close()
			return nil, err
		}
		existing[uid] = p
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	changedSet := map[int64]bool{}
	for uid := range existing {
		changedSet[uid] = true
		if newKind, ok := newKinds[uid]; !ok {
			if _, err := tx.Exec(`DELETE FROM mentions WHERE message_id = ? AND user_id = ?`, msgID, uid); err != nil {
				return nil, err
			}
		} else if existing[uid].kind != newKind {
			markUnread := newKind == "direct"
			if !markUnread {
				prevMuted, err := isMentionKindMutedTx(tx, uid, channelID, existing[uid].kind)
				if err != nil {
					return nil, err
				}
				nextMuted, err := isMentionKindMutedTx(tx, uid, channelID, newKind)
				if err != nil {
					return nil, err
				}
				markUnread = prevMuted && !nextMuted
			}
			if markUnread {
				if _, err := tx.Exec(`UPDATE mentions SET kind = ?, unread = 1 WHERE message_id = ? AND user_id = ?`, newKind, msgID, uid); err != nil {
					return nil, err
				}
			} else {
				if _, err := tx.Exec(`UPDATE mentions SET kind = ? WHERE message_id = ? AND user_id = ?`, newKind, msgID, uid); err != nil {
					return nil, err
				}
			}
		}
	}
	for uid, kind := range newKinds {
		changedSet[uid] = true
		if _, ok := existing[uid]; ok {
			continue
		}
		if _, err := tx.Exec(`INSERT INTO mentions (message_id, user_id, kind, unread) VALUES (?, ?, ?, 1)`, msgID, uid, kind); err != nil {
			return nil, err
		}
	}
	changed := make([]int64, 0, len(changedSet))
	for uid := range changedSet {
		changed = append(changed, uid)
	}
	return changed, nil
}

const mentionUnread = `n.unread != 0`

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
		        COALESCE(m.thread_root_id, 0),
		        c.type, c.name, c.position, c.permanent, n.kind, (`+mentionUnread+` AND `+mentionUnmuted+`)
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
			&m.ThreadRootID,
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
		`SELECT m.channel_id, COALESCE(m.thread_root_id, 0), n.kind, COUNT(*)
		 FROM mentions n JOIN messages m ON m.id = n.message_id
		 WHERE n.user_id = ? AND `+mentionUnread+` AND `+mentionUnmuted+`
		 GROUP BY m.channel_id, COALESCE(m.thread_root_id, 0), n.kind`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := []mentionCount{}
	for rows.Next() {
		var n mentionCount
		if err := rows.Scan(&n.ChannelID, &n.ThreadRootID, &n.Kind, &n.Count); err != nil {
			return nil, err
		}
		counts = append(counts, n)
	}
	return counts, rows.Err()
}
