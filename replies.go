package main

import (
	"database/sql"
	"strings"
)

const maxReplyExcerpt = 200

type ReplyRef struct {
	ID       int64  `json:"id"`
	Username string `json:"username,omitempty"`
	Body     string `json:"body,omitempty"`
	Deleted  bool   `json:"deleted,omitempty"`
}

func replyExcerpt(body string) string {
	collapsed := strings.Join(strings.Fields(body), " ")
	runes := []rune(collapsed)
	if len(runes) > maxReplyExcerpt {
		return string(runes[:maxReplyExcerpt]) + "…"
	}
	return collapsed
}

func (s *Server) validateReplyTarget(channelID, threadRootID, replyToID int64) bool {
	var targetChannel int64
	var targetRoot sql.NullInt64
	err := s.db.QueryRow(
		`SELECT channel_id, thread_root_id FROM messages WHERE id = ?`,
		replyToID,
	).Scan(&targetChannel, &targetRoot)
	if err != nil || targetChannel != channelID {
		return false
	}
	if threadRootID == 0 {
		return !targetRoot.Valid
	}
	return replyToID == threadRootID || (targetRoot.Valid && targetRoot.Int64 == threadRootID)
}

func (s *Server) loadReplyRef(replyToID int64) *ReplyRef {
	if replyToID <= 0 {
		return nil
	}
	var ref ReplyRef
	var body string
	err := s.db.QueryRow(
		`SELECT m.id, u.username, m.body FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?`,
		replyToID,
	).Scan(&ref.ID, &ref.Username, &body)
	if err == sql.ErrNoRows {
		return &ReplyRef{ID: replyToID, Deleted: true}
	}
	if err != nil {
		return nil
	}
	ref.Body = replyExcerpt(body)
	return &ref
}

func (s *Server) attachReplyRefs(msgs []Message) {
	seen := map[int64]bool{}
	var ids []any
	for _, m := range msgs {
		if m.ReplyToID > 0 && !seen[m.ReplyToID] {
			seen[m.ReplyToID] = true
			ids = append(ids, m.ReplyToID)
		}
	}
	if len(ids) == 0 {
		return
	}
	placeholders := strings.Repeat("?,", len(ids))
	placeholders = placeholders[:len(placeholders)-1]
	rows, err := s.db.Query(
		`SELECT m.id, u.username, m.body FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id IN (`+placeholders+`)`,
		ids...,
	)
	if err != nil {
		return
	}
	defer rows.Close()
	refs := make(map[int64]ReplyRef, len(ids))
	for rows.Next() {
		var ref ReplyRef
		var body string
		if rows.Scan(&ref.ID, &ref.Username, &body) == nil {
			ref.Body = replyExcerpt(body)
			refs[ref.ID] = ref
		}
	}
	for i := range msgs {
		if msgs[i].ReplyToID <= 0 {
			continue
		}
		if ref, ok := refs[msgs[i].ReplyToID]; ok {
			copyRef := ref
			msgs[i].ReplyTo = &copyRef
		} else {
			msgs[i].ReplyTo = &ReplyRef{ID: msgs[i].ReplyToID, Deleted: true}
		}
	}
}
