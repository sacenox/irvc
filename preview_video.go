package main

import (
	"mime"
	"net"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
)

const (
	videoKindEmbed  = "embed"
	videoKindStream = "stream"
	maxVideoDim     = 16384
	maxVideoEntries = 16
	maxStartSeconds = 7 * 24 * 3600
)

type PreviewVideo struct {
	URL    string `json:"url"`
	Kind   string `json:"kind"`
	Type   string `json:"type,omitempty"`
	Width  int    `json:"width,omitempty"`
	Height int    `json:"height,omitempty"`
}

type ogVideo struct {
	url       string
	secureURL string
	mediaType string
	width     int
	height    int
}

var (
	youtubeIDPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
	youtubeListPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{10,64}$`)
	vimeoIDPattern     = regexp.MustCompile(`^[0-9]{1,16}$`)
	vimeoHashPattern   = regexp.MustCompile(`^[0-9a-fA-F]{6,32}$`)
	dailymotionPattern = regexp.MustCompile(`^[A-Za-z0-9]{4,32}$`)
	streamablePattern  = regexp.MustCompile(`^[A-Za-z0-9]{4,16}$`)
	loomIDPattern      = regexp.MustCompile(`^[0-9a-fA-F]{16,64}$`)
	wistiaIDPattern    = regexp.MustCompile(`^[A-Za-z0-9]{6,32}$`)
	startTimePattern   = regexp.MustCompile(`^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$`)
)

func clampVideoDim(n int) int {
	if n <= 0 || n > maxVideoDim {
		return 0
	}
	return n
}

func parseVideoDim(raw string) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil {
		return 0
	}
	return clampVideoDim(n)
}

func splitPathSegments(p string) []string {
	trimmed := strings.Trim(p, "/")
	if trimmed == "" {
		return nil
	}
	return strings.Split(trimmed, "/")
}

func parseStartSeconds(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return ""
	}
	if n, err := strconv.Atoi(s); err == nil {
		if n > 0 && n <= maxStartSeconds {
			return strconv.Itoa(n)
		}
		return ""
	}
	m := startTimePattern.FindStringSubmatch(s)
	if m == nil {
		return ""
	}
	var total int
	for i, unit := range []int{3600, 60, 1} {
		if m[i+1] == "" {
			continue
		}
		n, err := strconv.Atoi(m[i+1])
		if err != nil || n < 0 {
			return ""
		}
		total += n * unit
	}
	if total <= 0 || total > maxStartSeconds {
		return ""
	}
	return strconv.Itoa(total)
}

func youtubeVideoID(u *url.URL) string {
	if u == nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Port() != "" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	segs := splitPathSegments(u.Path)
	var id string
	switch host {
	case "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com":
		if len(segs) == 2 && (segs[0] == "embed" || segs[0] == "v" || segs[0] == "shorts" || segs[0] == "live") {
			id = segs[1]
		} else if len(segs) == 1 && segs[0] == "watch" {
			id = u.Query().Get("v")
		}
	case "youtu.be", "www.youtu.be":
		if len(segs) == 1 {
			id = segs[0]
		}
	}
	if !youtubeIDPattern.MatchString(id) {
		return ""
	}
	return id
}

func vimeoVideoID(u *url.URL) (string, string) {
	if u == nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Port() != "" {
		return "", ""
	}
	host := strings.ToLower(u.Hostname())
	segs := splitPathSegments(u.Path)
	var id, hash string
	switch host {
	case "player.vimeo.com":
		if len(segs) != 2 || segs[0] != "video" || !vimeoIDPattern.MatchString(segs[1]) {
			return "", ""
		}
		id = segs[1]
	case "vimeo.com", "www.vimeo.com":
		switch {
		case (len(segs) == 1 || len(segs) == 2) && vimeoIDPattern.MatchString(segs[0]):
			id = segs[0]
			if len(segs) == 2 {
				hash = segs[1]
			}
		case len(segs) == 3 && segs[0] == "channels" && vimeoIDPattern.MatchString(segs[2]):
			id = segs[2]
		case len(segs) == 3 && segs[0] == "manage" && segs[1] == "videos" && vimeoIDPattern.MatchString(segs[2]):
			id = segs[2]
		case len(segs) == 4 && segs[0] == "groups" && segs[2] == "videos" && vimeoIDPattern.MatchString(segs[3]):
			id = segs[3]
		default:
			return "", ""
		}
	default:
		return "", ""
	}
	if qh := u.Query().Get("h"); qh != "" {
		hash = qh
	}
	if !vimeoHashPattern.MatchString(hash) {
		hash = ""
	}
	return id, hash
}

func canonicalEmbedURL(u *url.URL) string {
	if u == nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Port() != "" {
		return ""
	}
	if id := youtubeVideoID(u); id != "" {
		return buildYouTubeEmbed(id, u.Query())
	}
	if id, hash := vimeoVideoID(u); id != "" {
		return buildVimeoEmbed(id, hash)
	}
	host := strings.ToLower(u.Hostname())
	segs := splitPathSegments(u.Path)

	switch host {
	case "geo.dailymotion.com":
		if len(segs) != 1 || segs[0] != "player.html" {
			return ""
		}
		id := u.Query().Get("video")
		if !dailymotionPattern.MatchString(id) {
			return ""
		}
		q := url.Values{}
		q.Set("video", id)
		return (&url.URL{Scheme: "https", Host: "geo.dailymotion.com", Path: "/player.html", RawQuery: q.Encode()}).String()

	case "dailymotion.com", "www.dailymotion.com", "dai.ly":
		var id string
		if host == "dai.ly" && len(segs) == 1 {
			id = segs[0]
		} else if len(segs) == 3 && segs[0] == "embed" && segs[1] == "video" {
			id = segs[2]
		} else if len(segs) == 2 && segs[0] == "video" {
			id = segs[1]
		}
		if !dailymotionPattern.MatchString(id) {
			return ""
		}
		q := url.Values{}
		q.Set("video", id)
		return (&url.URL{Scheme: "https", Host: "geo.dailymotion.com", Path: "/player.html", RawQuery: q.Encode()}).String()

	case "streamable.com", "www.streamable.com":
		var id string
		if len(segs) == 2 && (segs[0] == "e" || segs[0] == "o") {
			id = segs[1]
		} else if len(segs) == 1 {
			id = segs[0]
		}
		if !streamablePattern.MatchString(id) {
			return ""
		}
		return (&url.URL{Scheme: "https", Host: "streamable.com", Path: "/e/" + id}).String()

	case "loom.com", "www.loom.com":
		if len(segs) != 2 || (segs[0] != "embed" && segs[0] != "share") || !loomIDPattern.MatchString(segs[1]) {
			return ""
		}
		return (&url.URL{Scheme: "https", Host: "www.loom.com", Path: "/embed/" + segs[1]}).String()

	case "fast.wistia.net", "fast.wistia.com":
		if len(segs) != 3 || segs[0] != "embed" || segs[1] != "iframe" || !wistiaIDPattern.MatchString(segs[2]) {
			return ""
		}
		return (&url.URL{Scheme: "https", Host: "fast.wistia.net", Path: "/embed/iframe/" + segs[2]}).String()
	}

	return ""
}

func buildYouTubeEmbed(id string, query url.Values) string {
	if !youtubeIDPattern.MatchString(id) {
		return ""
	}
	q := url.Values{}
	if sec := parseStartSeconds(query.Get("start")); sec != "" {
		q.Set("start", sec)
	} else if sec := parseStartSeconds(query.Get("t")); sec != "" {
		q.Set("start", sec)
	}
	if list := query.Get("list"); youtubeListPattern.MatchString(list) {
		q.Set("list", list)
	}
	return (&url.URL{
		Scheme:   "https",
		Host:     "www.youtube-nocookie.com",
		Path:     "/embed/" + id,
		RawQuery: q.Encode(),
	}).String()
}

func buildVimeoEmbed(id, hash string) string {
	q := url.Values{}
	if vimeoHashPattern.MatchString(hash) {
		q.Set("h", hash)
	}
	q.Set("dnt", "1")
	return (&url.URL{
		Scheme:   "https",
		Host:     "player.vimeo.com",
		Path:     "/video/" + id,
		RawQuery: q.Encode(),
	}).String()
}

func isPrivateHost(host string) bool {
	h := strings.ToLower(strings.TrimSuffix(host, "."))
	if h == "" || h == "localhost" || strings.HasSuffix(h, ".localhost") ||
		strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".internal") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		return !publicIP(ip)
	}
	return false
}

func directStreamType(u *url.URL, mediaType string, allowPrivate bool) string {
	if u == nil || u.User != nil || u.Hostname() == "" {
		return ""
	}
	if u.Scheme != "https" && (!allowPrivate || u.Scheme != "http") {
		return ""
	}
	if !allowPrivate && isPrivateHost(u.Hostname()) {
		return ""
	}
	switch mediaType {
	case "video/mp4", "video/webm":
		return mediaType
	case "":
		switch strings.ToLower(path.Ext(u.Path)) {
		case ".mp4":
			return "video/mp4"
		case ".webm":
			return "video/webm"
		}
	}
	return ""
}

func resolveVideoURL(baseURL *url.URL, raw string) *url.URL {
	if raw == "" {
		return nil
	}
	if baseURL != nil {
		u, err := baseURL.Parse(raw)
		if err != nil {
			return nil
		}
		return u
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil
	}
	return u
}

func resolvePreviewVideo(baseURL *url.URL, videos []ogVideo, allowPrivate bool) *PreviewVideo {
	var fallback *PreviewVideo

	for _, v := range videos {
		mediaType := ""
		if v.mediaType != "" {
			parsedType, _, err := mime.ParseMediaType(v.mediaType)
			if err != nil {
				continue
			}
			mediaType = strings.ToLower(parsedType)
		}

		candidates := make([]string, 0, 2)
		if v.secureURL != "" {
			candidates = append(candidates, v.secureURL)
		}
		if v.url != "" && v.url != v.secureURL {
			candidates = append(candidates, v.url)
		}

		for _, raw := range candidates {
			resolved := resolveVideoURL(baseURL, raw)
			if resolved == nil {
				continue
			}

			if mediaType == "" || mediaType == "text/html" {
				if embed := canonicalEmbedURL(resolved); embed != "" {
					return &PreviewVideo{
						URL:    embed,
						Kind:   videoKindEmbed,
						Width:  v.width,
						Height: v.height,
					}
				}
			}

			if fallback == nil {
				if streamType := directStreamType(resolved, mediaType, allowPrivate); streamType != "" {
					fallback = &PreviewVideo{
						URL:    resolved.String(),
						Kind:   videoKindStream,
						Type:   streamType,
						Width:  v.width,
						Height: v.height,
					}
				}
			}
		}
	}

	return fallback
}

func inferPreviewVideo(rawURL string) *PreviewVideo {
	if rawURL == "" {
		return nil
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil
	}
	embed := canonicalEmbedURL(u)
	if embed == "" {
		return nil
	}
	return &PreviewVideo{
		URL:  embed,
		Kind: videoKindEmbed,
	}
}
