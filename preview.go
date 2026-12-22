package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

const (
	maxPreviewBytes = 4 << 20
	maxPreviewImage = 2 << 20
	maxOEmbedBytes  = 256 << 10
	previewTimeout  = 10 * time.Second
	maxRedirects    = 5
	maxBackfillSeen = 8192
)

const (
	defaultYouTubeOEmbed = "https://www.youtube.com/oembed"
	defaultYouTubeThumb  = "https://i.ytimg.com"
	defaultVimeoOEmbed   = "https://vimeo.com/api/oembed.json"
)

const (
	kindCard  = "card"
	kindImage = "image"
	kindOther = "other"
	kindNone  = "none"
)

type Preview struct {
	URL         string        `json:"url"`
	Kind        string        `json:"kind"`
	Title       string        `json:"title,omitempty"`
	Description string        `json:"description,omitempty"`
	Image       string        `json:"image,omitempty"`
	Site        string        `json:"site,omitempty"`
	Video       *PreviewVideo `json:"video,omitempty"`
	Removed     bool          `json:"removed,omitempty"`
}

type oembedPayload struct {
	Title        string `json:"title"`
	AuthorName   string `json:"author_name"`
	Description  string `json:"description"`
	ProviderName string `json:"provider_name"`
	ThumbnailURL string `json:"thumbnail_url"`
	Width        int    `json:"width"`
	Height       int    `json:"height"`
}

type openGraph struct {
	title       string
	description string
	image       string
	siteName    string
	videos      []ogVideo
}

var (
	imageMarkdown = regexp.MustCompile(`!\[[^\]]*\]\([^)]*\)`)
	linkPattern   = regexp.MustCompile(`https?://[^\s<>]+`)
)

func firstLink(body string) string {
	loc := linkPattern.FindString(imageMarkdown.ReplaceAllString(body, " "))
	for loc != "" {
		last := loc[len(loc)-1]
		switch {
		case strings.IndexByte(".,;:!?'\"]}*", last) >= 0:
		case last == ')' && strings.Count(loc, ")") > strings.Count(loc, "("):
		default:
			u, err := url.Parse(loc)
			if err != nil || u.Host == "" {
				return ""
			}
			return loc
		}
		loc = loc[:len(loc)-1]
	}
	return ""
}

var errBlockedAddr = errors.New("address not allowed")

var extraBlocked = func() []*net.IPNet {
	var out []*net.IPNet
	for _, c := range []string{"100.64.0.0/10", "198.18.0.0/15", "192.0.0.0/24", "240.0.0.0/4", "0.0.0.0/8"} {
		_, n, _ := net.ParseCIDR(c)
		out = append(out, n)
	}
	return out
}()

func publicIP(ip net.IP) bool {
	if ip == nil || ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() {
		return false
	}
	for _, n := range extraBlocked {
		if n.Contains(ip) {
			return false
		}
	}
	return true
}

type previewer struct {
	client         *http.Client
	mediaDir       string
	allowPrivate   bool
	ytOEmbedURL    string
	ytThumbBase    string
	vimeoOEmbedURL string
	sem            chan struct{}
	mu             sync.Mutex
	seen           map[int64]struct{}
}

func newPreviewer(mediaDir string, allowPrivate bool) *previewer {
	dialer := &net.Dialer{
		Timeout: 5 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil || (!allowPrivate && !publicIP(net.ParseIP(host))) {
				return errBlockedAddr
			}
			return nil
		},
	}
	return &previewer{
		mediaDir:       mediaDir,
		allowPrivate:   allowPrivate,
		ytOEmbedURL:    defaultYouTubeOEmbed,
		ytThumbBase:    defaultYouTubeThumb,
		vimeoOEmbedURL: defaultVimeoOEmbed,
		sem:            make(chan struct{}, 4),
		seen:           make(map[int64]struct{}),
		client: &http.Client{
			Timeout: previewTimeout,
			Transport: &http.Transport{
				Proxy:                  nil,
				DialContext:            dialer.DialContext,
				TLSHandshakeTimeout:    5 * time.Second,
				ResponseHeaderTimeout:  5 * time.Second,
				MaxResponseHeaderBytes: 64 << 10,
				DisableKeepAlives:      true,
			},
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				if len(via) > maxRedirects {
					return errors.New("too many redirects")
				}
				if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
					return errors.New("bad redirect scheme")
				}
				return nil
			},
		},
	}
}

func (p *previewer) getStatus(ctx context.Context, rawURL, accept string) (*http.Response, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; irvc-link-preview)")
	req.Header.Set("Accept", accept)
	req.Header.Set("Accept-Language", "en")
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		status := resp.StatusCode
		resp.Body.Close()
		return nil, status, errors.New("status " + resp.Status)
	}
	return resp, resp.StatusCode, nil
}

func (p *previewer) get(ctx context.Context, rawURL, accept string) (*http.Response, error) {
	resp, _, err := p.getStatus(ctx, rawURL, accept)
	return resp, err
}

func (p *previewer) fetchOEmbed(ctx context.Context, endpoint, targetURL string) (*oembedPayload, int, error) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return nil, 0, err
	}
	q := u.Query()
	q.Set("url", targetURL)
	if strings.HasSuffix(u.Path, "/oembed") {
		q.Set("format", "json")
	}
	u.RawQuery = q.Encode()
	resp, status, err := p.getStatus(ctx, u.String(), "application/json")
	if err != nil {
		return nil, status, err
	}
	defer resp.Body.Close()
	var oe oembedPayload
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxOEmbedBytes)).Decode(&oe); err != nil {
		return nil, status, err
	}
	return &oe, status, nil
}

func (p *previewer) cacheHTTPImage(ctx context.Context, raw string) string {
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	return p.cacheImage(ctx, u.String())
}

func (p *previewer) fetchVideoOEmbed(ctx context.Context, link string, parsed *url.URL) (*Preview, bool) {
	if ytID := youtubeVideoID(parsed); ytID != "" && p.ytOEmbedURL != "" {
		embed := canonicalEmbedURL(parsed)
		oe, status, err := p.fetchOEmbed(ctx, p.ytOEmbedURL, "https://www.youtube.com/watch?v="+ytID)
		if status == http.StatusNotFound || status == http.StatusBadRequest {
			return &Preview{URL: link, Kind: kindNone}, true
		}
		if err != nil {
			log.Printf("preview: youtube oembed %s failed (status=%d): %v", ytID, status, err)
			return nil, false
		}
		thumb := p.cacheHTTPImage(ctx, oe.ThumbnailURL)
		if thumb == "" && p.ytThumbBase != "" {
			thumb = p.cacheHTTPImage(ctx, strings.TrimRight(p.ytThumbBase, "/")+"/vi/"+ytID+"/hqdefault.jpg")
		}
		site := clip(cleanText(oe.ProviderName), 80)
		if site == "" {
			site = "YouTube"
		}
		return &Preview{
			URL:         link,
			Kind:        kindCard,
			Title:       clip(cleanText(oe.Title), 200),
			Description: clip(cleanText(oe.AuthorName), 300),
			Image:       thumb,
			Site:        site,
			Video: &PreviewVideo{
				URL:    embed,
				Kind:   videoKindEmbed,
				Width:  clampVideoDim(oe.Width),
				Height: clampVideoDim(oe.Height),
			},
		}, true
	}

	if vimeoID, hash := vimeoVideoID(parsed); vimeoID != "" && p.vimeoOEmbedURL != "" {
		embed := canonicalEmbedURL(parsed)
		target := "https://vimeo.com/" + vimeoID
		if hash != "" {
			target += "/" + hash
		}
		oe, status, err := p.fetchOEmbed(ctx, p.vimeoOEmbedURL, target)
		if status == http.StatusNotFound || status == http.StatusBadRequest {
			return &Preview{URL: link, Kind: kindNone}, true
		}
		if err != nil {
			log.Printf("preview: vimeo oembed %s failed (status=%d): %v", vimeoID, status, err)
			return nil, false
		}
		desc := cleanText(oe.Description)
		if desc == "" {
			desc = cleanText(oe.AuthorName)
		}
		site := clip(cleanText(oe.ProviderName), 80)
		if site == "" {
			site = "Vimeo"
		}
		return &Preview{
			URL:         link,
			Kind:        kindCard,
			Title:       clip(cleanText(oe.Title), 200),
			Description: clip(desc, 300),
			Image:       p.cacheHTTPImage(ctx, oe.ThumbnailURL),
			Site:        site,
			Video: &PreviewVideo{
				URL:    embed,
				Kind:   videoKindEmbed,
				Width:  clampVideoDim(oe.Width),
				Height: clampVideoDim(oe.Height),
			},
		}, true
	}

	return nil, false
}

func (p *previewer) fetch(ctx context.Context, link string) *Preview {
	parsed, _ := url.Parse(link)
	if out, done := p.fetchVideoOEmbed(ctx, link, parsed); done {
		return out
	}
	out := p.fetchHTML(ctx, link)
	if (out == nil || out.Kind == kindNone) && parsed != nil {
		if ytID := youtubeVideoID(parsed); ytID != "" && p.ytThumbBase != "" {
			if thumb := p.cacheHTTPImage(ctx, strings.TrimRight(p.ytThumbBase, "/")+"/vi/"+ytID+"/hqdefault.jpg"); thumb != "" {
				return &Preview{
					URL:   link,
					Kind:  kindCard,
					Image: thumb,
					Site:  "YouTube",
					Video: &PreviewVideo{
						URL:  canonicalEmbedURL(parsed),
						Kind: videoKindEmbed,
					},
				}
			}
		}
	}
	return out
}

func (p *previewer) fetchHTML(ctx context.Context, link string) *Preview {
	resp, status, err := p.getStatus(ctx, link, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1")
	if err != nil {
		if inferPreviewVideo(link) != nil {
			log.Printf("preview: fetch %s failed (status=%d): %v", link, status, err)
		}
		return nil
	}
	defer resp.Body.Close()
	out := &Preview{URL: link, Kind: kindOther}

	ctype := resp.Header.Get("Content-Type")
	media, _, _ := mime.ParseMediaType(ctype)
	switch {
	case strings.HasPrefix(media, "image/"):
		out.Kind = kindImage
		return out
	case media != "text/html" && media != "application/xhtml+xml":
		return out
	}

	var baseURL *url.URL
	if resp.Request != nil {
		baseURL = resp.Request.URL
	}
	if baseURL != nil && strings.HasPrefix(strings.ToLower(baseURL.Hostname()), "consent.") {
		out.Kind = kindNone
		return out
	}
	og := parseOpenGraph(io.LimitReader(resp.Body, maxPreviewBytes), ctype)
	video := resolvePreviewVideo(baseURL, og.videos, p.allowPrivate)
	if video == nil && (og.title != "" || og.description != "" || og.image != "") {
		if baseURL != nil {
			video = inferPreviewVideo(baseURL.String())
		}
		if video == nil {
			video = inferPreviewVideo(link)
		}
	}
	if og.title == "" && og.description == "" && og.image == "" && video == nil {
		out.Kind = kindNone
		return out
	}
	out.Kind = kindCard
	out.Title = clip(og.title, 200)
	out.Description = clip(og.description, 300)
	out.Site = clip(og.siteName, 80)
	out.Video = video
	if og.image != "" && baseURL != nil {
		if ref, err := baseURL.Parse(og.image); err == nil && (ref.Scheme == "http" || ref.Scheme == "https") {
			out.Image = p.cacheImage(ctx, ref.String())
		}
	}
	return out
}

func parseOpenGraph(r io.Reader, contentType string) openGraph {
	var og openGraph
	if cr, err := charset.NewReader(r, contentType); err == nil {
		r = cr
	}
	z := html.NewTokenizer(r)
	for {
		switch z.Next() {
		case html.ErrorToken:
			return og
		case html.EndTagToken:
			if name, _ := z.TagName(); string(name) == "head" {
				return og
			}
		case html.StartTagToken, html.SelfClosingTagToken:
			name, hasAttr := z.TagName()
			switch string(name) {
			case "body":
				return og
			case "meta":
				if !hasAttr {
					continue
				}
				var prop, content string
				for {
					k, v, more := z.TagAttr()
					switch string(k) {
					case "property", "name":
						if prop == "" {
							prop = strings.ToLower(string(v))
						}
					case "content":
						content = string(v)
					}
					if !more {
						break
					}
				}
				key, ok := strings.CutPrefix(prop, "og:")
				if !ok {
					continue
				}
				val := cleanText(content)
				if val == "" {
					continue
				}
				switch key {
				case "title":
					if og.title == "" {
						og.title = val
					}
				case "description":
					if og.description == "" {
						og.description = val
					}
				case "image":
					if og.image == "" {
						og.image = val
					}
				case "site_name":
					if og.siteName == "" {
						og.siteName = val
					}
				case "video", "video:url":
					if len(og.videos) == 0 {
						og.videos = append(og.videos, ogVideo{url: val})
					} else {
						last := &og.videos[len(og.videos)-1]
						switch {
						case last.url == "" && (last.secureURL == "" || last.mediaType == ""):
							last.url = val
						case last.url == val && last.mediaType == "":
						case len(og.videos) < maxVideoEntries:
							og.videos = append(og.videos, ogVideo{url: val})
						}
					}
				case "video:secure_url":
					if len(og.videos) == 0 {
						og.videos = append(og.videos, ogVideo{secureURL: val})
					} else {
						last := &og.videos[len(og.videos)-1]
						if last.secureURL == "" {
							last.secureURL = val
						} else if len(og.videos) < maxVideoEntries {
							og.videos = append(og.videos, ogVideo{secureURL: val})
						}
					}
				case "video:type":
					if len(og.videos) == 0 {
						og.videos = append(og.videos, ogVideo{mediaType: val})
					} else {
						last := &og.videos[len(og.videos)-1]
						if last.mediaType == "" {
							last.mediaType = val
						} else if len(og.videos) < maxVideoEntries {
							og.videos = append(og.videos, ogVideo{mediaType: val})
						}
					}
				case "video:width":
					if n := parseVideoDim(val); n > 0 {
						if len(og.videos) == 0 {
							og.videos = append(og.videos, ogVideo{width: n})
						} else if last := &og.videos[len(og.videos)-1]; last.width == 0 {
							last.width = n
						}
					}
				case "video:height":
					if n := parseVideoDim(val); n > 0 {
						if len(og.videos) == 0 {
							og.videos = append(og.videos, ogVideo{height: n})
						} else if last := &og.videos[len(og.videos)-1]; last.height == 0 {
							last.height = n
						}
					}
				}
			}
		}
	}
}

var entity = regexp.MustCompile(`&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);`)

func cleanText(s string) string {
	s = strings.ToValidUTF8(s, "")
	if entity.MatchString(s) {
		s = html.UnescapeString(s)
	}
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && !unicode.IsSpace(r) {
			return -1
		}
		return r
	}, s)
	return strings.Join(strings.Fields(s), " ")
}

func clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:n-1])) + "…"
}

func (p *previewer) cacheImage(ctx context.Context, src string) string {
	resp, err := p.get(ctx, src, "image/*")
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxPreviewImage+1))
	if err != nil || len(data) > maxPreviewImage || len(data) == 0 {
		return ""
	}
	ct := http.DetectContentType(data)
	ext, ok := mediaExt[ct]
	if !ok || !strings.HasPrefix(ct, "image/") {
		return ""
	}
	name := randToken() + ext
	if err := os.WriteFile(filepath.Join(p.mediaDir, name), data, 0o644); err != nil {
		return ""
	}
	return "/api/media/" + name
}

func (s *Server) messagePreview(msgID int64) *Preview {
	var raw sql.NullString
	if s.db.QueryRow(`SELECT preview FROM messages WHERE id = ?`, msgID).Scan(&raw) != nil {
		return nil
	}
	return decodePreview(raw.String)
}

func decodePreview(raw string) *Preview {
	if raw == "" {
		return nil
	}
	var p Preview
	if json.Unmarshal([]byte(raw), &p) != nil {
		return nil
	}
	if p.Kind == kindCard && p.Video == nil {
		p.Video = inferPreviewVideo(p.URL)
	}
	return &p
}

func (p *previewer) claim(msgID int64) bool {
	if p == nil || msgID <= 0 {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if _, ok := p.seen[msgID]; ok || len(p.seen) >= maxBackfillSeen {
		return false
	}
	p.seen[msgID] = struct{}{}
	return true
}

func needsPreviewBackfill(m Message) bool {
	link := firstLink(m.Body)
	if link == "" {
		return false
	}
	if m.Preview == nil {
		return true
	}
	if m.Preview.Kind == kindNone && !m.Preview.Removed {
		return m.Preview.URL != link || inferPreviewVideo(link) != nil
	}
	return false
}

func (s *Server) backfillPreviews(msgs []Message) {
	if s.previews == nil {
		return
	}
	for _, m := range msgs {
		if !needsPreviewBackfill(m) {
			continue
		}
		if s.previews.claim(m.ID) {
			go s.refreshPreview(m.ID)
		}
	}
}

func (s *Server) refreshPreview(msgID int64) {
	s.previews.sem <- struct{}{}
	defer func() { <-s.previews.sem }()

	var body string
	var raw sql.NullString
	var channelID int64
	if s.db.QueryRow(`SELECT body, preview, channel_id FROM messages WHERE id = ?`, msgID).Scan(&body, &raw, &channelID) != nil {
		return
	}
	old := decodePreview(raw.String)
	link := firstLink(body)

	var next *Preview
	if link != "" {
		retryNone := old != nil && old.Kind == kindNone && !old.Removed && (old.URL != link || inferPreviewVideo(link) != nil)
		if old != nil && old.URL == link && !retryNone {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), previewTimeout)
		defer cancel()
		if next = s.previews.fetch(ctx, link); next == nil {
			return
		}
	}

	stored := ""
	if next != nil {
		b, _ := json.Marshal(next)
		stored = string(b)
	}
	res, err := s.db.Exec(
		`UPDATE messages SET preview = NULLIF(?, '') WHERE id = ? AND COALESCE(preview, '') = ?`,
		stored, msgID, raw.String,
	)
	if err != nil {
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return
	}
	if (old != nil && old.Kind == kindCard) || (next != nil && next.Kind == kindCard) {
		s.broadcastMessage(msgID, channelID)
	}
}

func (s *Server) broadcastMessage(msgID, channelID int64) {
	if m, ok := s.loadMessage(msgID); ok {
		s.notifyChannel(channelID, event{Type: "message_edit", Message: &m})
	}
}

func (s *Server) loadMessage(msgID int64) (m Message, ok bool) {
	var raw sql.NullString
	err := s.db.QueryRow(
		`SELECT m.id, m.channel_id, m.user_id, u.username, m.body, m.created_at, COALESCE(m.edited_at, 0), m.preview, COALESCE(m.reply_to_id, 0), COALESCE(m.thread_root_id, 0)
		 FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?`, msgID,
	).Scan(&m.ID, &m.ChannelID, &m.UserID, &m.Username, &m.Body, &m.CreatedAt, &m.EditedAt, &raw, &m.ReplyToID, &m.ThreadRootID)
	if err != nil {
		return m, false
	}
	m.Preview = decodePreview(raw.String)
	m.ReplyTo = s.loadReplyRef(m.ReplyToID)
	m.Reactions = s.messageReactions(m.ID)
	if m.ThreadRootID == 0 {
		one := []Message{m}
		s.attachThreadSummaries(one)
		m = one[0]
	}
	return m, true
}

var errNoPreview = errors.New("no preview")

func (s *Server) removePreview(msgID, userID int64) (channelID int64, err error) {
	var raw sql.NullString
	if err := s.db.QueryRow(
		`SELECT channel_id, preview FROM messages WHERE id = ? AND user_id = ?`, msgID, userID,
	).Scan(&channelID, &raw); err != nil {
		return 0, err
	}
	old := decodePreview(raw.String)
	if old == nil || old.Kind != kindCard {
		return channelID, errNoPreview
	}
	b, _ := json.Marshal(Preview{URL: old.URL, Kind: kindNone, Removed: true})
	if _, err := s.db.Exec(`UPDATE messages SET preview = ? WHERE id = ?`, string(b), msgID); err != nil {
		return 0, err
	}
	if name, ok := strings.CutPrefix(old.Image, "/api/media/"); ok && mediaName.MatchString(name) {
		os.Remove(filepath.Join(s.cfg.MediaDir, name))
	}
	return channelID, nil
}

func (s *Server) handleDeletePreview(c *gin.Context) {
	msgID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad message"})
		return
	}
	user := c.MustGet("user").(User)
	if !s.checkOwnMessage(c, msgID, user.ID) {
		return
	}
	channelID, err := s.removePreview(msgID, user.ID)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		c.JSON(http.StatusNotFound, gin.H{"error": "message not found"})
		return
	case errors.Is(err, errNoPreview):
	case err != nil:
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	m, ok := s.loadMessage(msgID)
	if !ok {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	s.notifyChannel(channelID, event{Type: "message_edit", Message: &m})
	c.JSON(http.StatusOK, m)
}
