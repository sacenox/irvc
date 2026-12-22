package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestFirstLink(t *testing.T) {
	cases := map[string]string{
		"look https://example.com/a?b=1.":                    "https://example.com/a?b=1",
		"(see https://example.com/x)":                        "https://example.com/x",
		"https://en.wikipedia.org/wiki/Go_(language) neat":   "https://en.wikipedia.org/wiki/Go_(language)",
		"![gif](https://media.giphy.com/a.gif)\nno link":     "",
		"![gif](https://x.test/a.gif) then http://b.test/ok": "http://b.test/ok",
		"first https://one.test second https://two.test":     "https://one.test",
		"just text, ftp://nope.test":                         "",
	}
	for in, want := range cases {
		if got := firstLink(in); got != want {
			t.Errorf("firstLink(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPublicIP(t *testing.T) {
	for ip, want := range map[string]bool{
		"8.8.8.8": true, "2606:4700::1111": true,
		"127.0.0.1": false, "::1": false, "10.1.2.3": false, "192.168.0.9": false,
		"172.16.5.5": false, "169.254.169.254": false, "100.64.0.1": false,
		"0.0.0.0": false, "fe80::1": false, "fd00::1": false, "::ffff:127.0.0.1": false,
	} {
		if got := publicIP(net.ParseIP(ip)); got != want {
			t.Errorf("publicIP(%s) = %v, want %v", ip, got, want)
		}
	}
}

func TestPreviewFetch(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\n" + strings.Repeat("x", 64))
	mux := http.NewServeMux()
	mux.HandleFunc("/page", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write([]byte(`<html><head><title>ignored</title>
			<meta property="og:title" content="  Hello   World ">
			<meta property="og:description" content="A &amp; B">
			<meta name="og:site_name" content="Example">
			<meta property="og:image" content="/pic.png">
			</head><body><meta property="og:title" content="late"></body></html>`))
	})
	mux.HandleFunc("/pic.png", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		w.Write(png)
	})
	mux.HandleFunc("/plain", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte(`<html><head><title>no og</title></head><body>hi</body></html>`))
	})
	mux.HandleFunc("/file", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/zip")
		w.Write([]byte("PK"))
	})
	mux.HandleFunc("/huge", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte("<html><head>"))
		junk := []byte(strings.Repeat("<!-- x -->", 1000))
		for {
			if _, err := w.Write(junk); err != nil {
				return
			}
		}
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	dir := t.TempDir()
	p := newPreviewer(dir, true)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	card := p.fetch(ctx, srv.URL+"/page")
	if card == nil || card.Kind != kindCard || card.Title != "Hello World" ||
		card.Description != "A & B" || card.Site != "Example" {
		t.Fatalf("bad card: %+v", card)
	}
	if !strings.HasPrefix(card.Image, "/api/media/") || !strings.HasSuffix(card.Image, ".png") {
		t.Fatalf("thumbnail should be cached locally, got %q", card.Image)
	}
	if _, err := os.Stat(dir + "/" + strings.TrimPrefix(card.Image, "/api/media/")); err != nil {
		t.Fatalf("cached image missing: %v", err)
	}

	for path, kind := range map[string]string{"/pic.png": kindImage, "/file": kindOther, "/plain": kindNone, "/huge": kindNone} {
		if got := p.fetch(ctx, srv.URL+path); got == nil || got.Kind != kind {
			t.Errorf("%s: got %+v, want kind %s", path, got, kind)
		}
	}

	if got := newPreviewer(dir, false).fetch(ctx, srv.URL+"/page"); got != nil {
		t.Errorf("loopback must be blocked by default, got %+v", got)
	}
}

func TestParseOpenGraphEntities(t *testing.T) {
	doc := `<head>
		<meta property="og:title" content="Tom &amp;amp; Jerry &#8217;s &quot;best&quot;">
		<meta property="og:description" content="1 &lt; 2 &amp;&amp; &lt;b&gt;bold&lt;/b&gt;">
		<meta property="og:site_name" content="Plain &amp; simple">
		<meta property="og:image" content="a&#0;b&#7;c">
		</head>`
	og := parseOpenGraph(strings.NewReader(doc), "text/html; charset=utf-8")
	if og.title != `Tom & Jerry ’s "best"` {
		t.Errorf("og:title = %q, want %q", og.title, `Tom & Jerry ’s "best"`)
	}
	if og.description != "1 < 2 && <b>bold</b>" {
		t.Errorf("og:description = %q, want %q", og.description, "1 < 2 && <b>bold</b>")
	}
	if og.siteName != "Plain & simple" {
		t.Errorf("og:site_name = %q, want %q", og.siteName, "Plain & simple")
	}
	if strings.ContainsAny(og.image, "\x00\x07") {
		t.Errorf("control characters survived: %q", og.image)
	}
}

func TestPreviewVideoEmbedsAndTrustBoundary(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\n" + strings.Repeat("x", 64))
	mux := http.NewServeMux()
	mux.HandleFunc("/pic.png", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		w.Write(png)
	})
	mux.HandleFunc("/youtube", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write([]byte(`<html><head>
			<meta property="og:site_name" content="YouTube">
			<meta property="og:title" content="Demo Video">
			<meta property="og:image" content="/pic.png">
			<meta property="og:video:url" content="https://www.youtube.com/embed/dQw4w9WgXcQ?start=42&amp;feature=oembed">
			<meta property="og:video:secure_url" content="https://www.youtube.com/embed/dQw4w9WgXcQ?start=42">
			<meta property="og:video:type" content="text/html">
			<meta property="og:video:width" content="1280">
			<meta property="og:video:height" content="720">
			<meta property="og:video:tag" content="music">
		</head></html>`))
	})
	mux.HandleFunc("/vimeo-flash-first", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write([]byte(`<html><head>
			<meta property="og:title" content="Vimeo Clip">
			<meta property="og:video:url" content="https://vimeo.com/moogaloop.swf?clip_id=76979871">
			<meta property="og:video:type" content="application/x-shockwave-flash">
			<meta property="og:video" content="https://player.vimeo.com/video/76979871?h=8272103f6e">
			<meta property="og:video:url" content="https://player.vimeo.com/video/76979871?h=8272103f6e">
			<meta property="og:video:secure_url" content="https://player.vimeo.com/video/76979871?h=8272103f6e">
			<meta property="og:video:type" content="text/html">
			<meta property="og:video:width" content="1920">
			<meta property="og:video:height" content="1080">
		</head></html>`))
	})
	mux.HandleFunc("/untrusted-iframe", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write([]byte(`<html><head>
			<meta property="og:title" content="Sketchy Embed">
			<meta property="og:video:url" content="https://evil.example/embed/123">
			<meta property="og:video:type" content="text/html">
			<meta property="og:video:width" content="640">
			<meta property="og:video:height" content="360">
		</head></html>`))
	})
	mux.HandleFunc("/direct-mp4", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write([]byte(`<html><head>
			<meta property="og:video:secure_url" content="https://cdn.example.com/clip.mp4">
			<meta property="og:video:type" content="video/mp4">
			<meta property="og:video:width" content="640">
			<meta property="og:video:height" content="480">
		</head></html>`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	dir := t.TempDir()
	p := newPreviewer(dir, true)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	yt := p.fetch(ctx, srv.URL+"/youtube")
	if yt == nil || yt.Kind != kindCard || yt.Video == nil {
		t.Fatalf("expected youtube video card, got %+v", yt)
	}
	if yt.Video.Kind != videoKindEmbed ||
		yt.Video.URL != "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42" ||
		yt.Video.Width != 1280 || yt.Video.Height != 720 {
		t.Fatalf("unexpected youtube video: %+v", yt.Video)
	}

	vm := p.fetch(ctx, srv.URL+"/vimeo-flash-first")
	if vm == nil || vm.Video == nil {
		t.Fatalf("expected vimeo video card, got %+v", vm)
	}
	if vm.Video.Kind != videoKindEmbed ||
		vm.Video.URL != "https://player.vimeo.com/video/76979871?dnt=1&h=8272103f6e" ||
		vm.Video.Width != 1920 || vm.Video.Height != 1080 {
		t.Fatalf("unexpected vimeo video: %+v", vm.Video)
	}

	untrusted := p.fetch(ctx, srv.URL+"/untrusted-iframe")
	if untrusted == nil || untrusted.Kind != kindCard || untrusted.Video != nil {
		t.Fatalf("untrusted iframe host must be ignored, got %+v", untrusted)
	}

	mp4 := p.fetch(ctx, srv.URL+"/direct-mp4")
	if mp4 == nil || mp4.Kind != kindCard || mp4.Video == nil {
		t.Fatalf("video-only direct mp4 page should produce card, got %+v", mp4)
	}
	if mp4.Video.Kind != videoKindStream || mp4.Video.Type != "video/mp4" ||
		mp4.Video.URL != "https://cdn.example.com/clip.mp4" ||
		mp4.Video.Width != 640 || mp4.Video.Height != 480 {
		t.Fatalf("unexpected direct mp4 video: %+v", mp4.Video)
	}
}

func TestResolvePreviewVideoCases(t *testing.T) {
	cases := []struct {
		name         string
		videos       []ogVideo
		allowPrivate bool
		wantKind     string
		wantURL      string
		wantType     string
	}{
		{
			name:     "youtube watch with t",
			videos:   []ogVideo{{url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s", mediaType: "text/html"}},
			wantKind: videoKindEmbed,
			wantURL:  "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90",
		},
		{
			name:     "youtu.be short link",
			videos:   []ogVideo{{url: "https://youtu.be/dQw4w9WgXcQ?t=15"}},
			wantKind: videoKindEmbed,
			wantURL:  "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=15",
		},
		{
			name:   "youtube invalid id rejected",
			videos: []ogVideo{{url: "https://www.youtube.com/embed/bad", mediaType: "text/html"}},
		},
		{
			name:     "dailymotion embed",
			videos:   []ogVideo{{url: "https://www.dailymotion.com/embed/video/x8m3c7q", mediaType: "text/html"}},
			wantKind: videoKindEmbed,
			wantURL:  "https://geo.dailymotion.com/player.html?video=x8m3c7q",
		},
		{
			name:     "streamable embed preferred over mp4",
			videos:   []ogVideo{{url: "https://cdn.streamable.com/x.mp4", mediaType: "video/mp4"}, {url: "https://streamable.com/e/abc123", mediaType: "text/html"}},
			wantKind: videoKindEmbed,
			wantURL:  "https://streamable.com/e/abc123",
		},
		{
			name:     "loom embed",
			videos:   []ogVideo{{url: "https://www.loom.com/embed/0123456789abcdef0123456789abcdef", mediaType: "text/html"}},
			wantKind: videoKindEmbed,
			wantURL:  "https://www.loom.com/embed/0123456789abcdef0123456789abcdef",
		},
		{
			name:     "wistia embed",
			videos:   []ogVideo{{url: "https://fast.wistia.net/embed/iframe/avk9twrrbn", mediaType: "text/html"}},
			wantKind: videoKindEmbed,
			wantURL:  "https://fast.wistia.net/embed/iframe/avk9twrrbn",
		},
		{
			name:     "direct webm by extension",
			videos:   []ogVideo{{url: "https://media.example.org/demo.webm"}},
			wantKind: videoKindStream,
			wantURL:  "https://media.example.org/demo.webm",
			wantType: "video/webm",
		},
		{
			name:   "direct stream rejects http in production",
			videos: []ogVideo{{url: "http://media.example.org/demo.mp4", mediaType: "video/mp4"}},
		},
		{
			name:   "direct stream rejects private ip in production",
			videos: []ogVideo{{url: "https://127.0.0.1/demo.mp4", mediaType: "video/mp4"}},
		},
		{
			name:   "direct stream rejects localhost in production",
			videos: []ogVideo{{url: "https://localhost/demo.mp4", mediaType: "video/mp4"}},
		},
		{
			name:         "direct stream allows http when allowPrivate",
			videos:       []ogVideo{{url: "http://127.0.0.1:9999/demo.mp4", mediaType: "video/mp4"}},
			allowPrivate: true,
			wantKind:     videoKindStream,
			wantURL:      "http://127.0.0.1:9999/demo.mp4",
			wantType:     "video/mp4",
		},
		{
			name:   "javascript scheme rejected",
			videos: []ogVideo{{url: "javascript:alert(1)", mediaType: "text/html"}},
		},
		{
			name:   "flash rejected even on trusted host",
			videos: []ogVideo{{url: "https://www.youtube.com/v/dQw4w9WgXcQ", mediaType: "application/x-shockwave-flash"}},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := resolvePreviewVideo(nil, tc.videos, tc.allowPrivate)
			if tc.wantKind == "" {
				if got != nil {
					t.Fatalf("got %+v, want nil", got)
				}
				return
			}
			if got == nil {
				t.Fatalf("got nil, want %s %s", tc.wantKind, tc.wantURL)
			}
			if got.Kind != tc.wantKind || got.URL != tc.wantURL || got.Type != tc.wantType {
				t.Fatalf("got %+v, want kind=%q url=%q type=%q", got, tc.wantKind, tc.wantURL, tc.wantType)
			}
		})
	}
}
