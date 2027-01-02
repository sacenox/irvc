package main

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/color"
	imggif "image/gif"
	"image/jpeg"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func avatarTestServer(t *testing.T) (*Server, *gin.Engine) {
	t.Helper()
	cfg := LoadConfig()
	cfg.SessionSecret = "secret"
	cfg.MediaDir = t.TempDir()
	cfg.TrustedUsers = []string{"ana"}
	db := OpenDB(filepath.Join(t.TempDir(), "t.db"))
	t.Cleanup(func() { db.Close() })
	s := &Server{cfg: cfg, db: db, hub: newHub(db), previews: newPreviewer(cfg.MediaDir, false)}
	for i, name := range []string{"ana", "bob"} {
		db.Exec(`INSERT INTO users (id, username, pass_hash, created_at) VALUES (?, ?, 'x', 0)`, i+1, name)
		db.Exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`, name, i+1, int64(1)<<40)
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	s.mountAPI(r)
	return s, r
}

func putAvatarReq(t *testing.T, s *Server, r *gin.Engine, user, filename string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreateFormFile("file", filename)
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := part.Write(data); err != nil {
		t.Fatalf("write file: %v", err)
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("close multipart: %v", err)
	}
	req := httptest.NewRequest(http.MethodPut, "/api/v1/me/avatar", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign(user)})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func makeRectImage(w, h int, fn func(x, y int) color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, fn(x, y))
		}
	}
	return img
}

func encodePNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func encodeJPEGWithExif(t *testing.T, img image.Image, orient uint16, bigEndian bool, gpsNote string) []byte {
	t.Helper()
	var raw bytes.Buffer
	if err := jpeg.Encode(&raw, img, &jpeg.Options{Quality: 98}); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	b := raw.Bytes()
	if len(b) < 2 || b[0] != 0xFF || b[1] != 0xD8 {
		t.Fatal("missing SOI")
	}

	var order binary.ByteOrder = binary.LittleEndian
	orderTag := []byte("II")
	if bigEndian {
		order = binary.BigEndian
		orderTag = []byte("MM")
	}

	var tiff bytes.Buffer
	tiff.Write(orderTag)
	_ = binary.Write(&tiff, order, uint16(0x002A))
	_ = binary.Write(&tiff, order, uint32(8))
	_ = binary.Write(&tiff, order, uint16(1))
	_ = binary.Write(&tiff, order, uint16(0x0112))
	_ = binary.Write(&tiff, order, uint16(3))
	_ = binary.Write(&tiff, order, uint32(1))
	_ = binary.Write(&tiff, order, orient)
	_ = binary.Write(&tiff, order, uint16(0))
	_ = binary.Write(&tiff, order, uint32(0))
	if gpsNote != "" {
		tiff.WriteString(gpsNote)
	}

	var app1 bytes.Buffer
	app1.WriteString("Exif\x00\x00")
	app1.Write(tiff.Bytes())

	var out bytes.Buffer
	out.Write(b[:2])
	out.Write([]byte{0xFF, 0xE1})
	_ = binary.Write(&out, binary.BigEndian, uint16(app1.Len()+2))
	out.Write(app1.Bytes())
	out.Write(b[2:])
	return out.Bytes()
}

func encodeAnimatedGIF(t *testing.T) []byte {
	t.Helper()
	pal := color.Palette{color.RGBA{220, 40, 40, 255}, color.RGBA{40, 40, 220, 255}}
	f1 := image.NewPaletted(image.Rect(0, 0, 20, 20), pal)
	for i := range f1.Pix {
		f1.Pix[i] = 0
	}
	f2 := image.NewPaletted(image.Rect(0, 0, 20, 20), pal)
	for i := range f2.Pix {
		f2.Pix[i] = 1
	}
	var buf bytes.Buffer
	if err := imggif.EncodeAll(&buf, &imggif.GIF{
		Image: []*image.Paletted{f1, f2},
		Delay: []int{10, 10},
	}); err != nil {
		t.Fatalf("encode gif: %v", err)
	}
	return buf.Bytes()
}

func makeBombPNGHeader(t *testing.T, w, h uint32) []byte {
	t.Helper()
	valid := encodePNG(t, makeRectImage(2, 2, func(x, y int) color.NRGBA {
		return color.NRGBA{10, 20, 30, 255}
	}))
	out := append([]byte(nil), valid...)
	binary.BigEndian.PutUint32(out[16:20], w)
	binary.BigEndian.PutUint32(out[20:24], h)
	return out
}

func decodePNG(t *testing.T, data []byte) *image.NRGBA {
	t.Helper()
	img, format, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("decode png: %v", err)
	}
	if format != "png" {
		t.Fatalf("got format %q, want png", format)
	}
	return toNRGBA(img)
}

func TestAvatarMigrationIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	rawDB, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open legacy db: %v", err)
	}
	for _, stmt := range []string{
		`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, created_at INTEGER NOT NULL)`,
		`INSERT INTO users (username, pass_hash, created_at) VALUES ('ana', 'x', 100)`,
	} {
		if _, err := rawDB.Exec(stmt); err != nil {
			t.Fatalf("seed legacy: %v", err)
		}
	}
	rawDB.Close()

	for range 2 {
		db := OpenDB(path)
		var avatar string
		if err := db.QueryRow(`SELECT avatar FROM users WHERE username = 'ana'`).Scan(&avatar); err != nil {
			t.Fatalf("select avatar: %v", err)
		}
		if avatar != "" {
			t.Fatalf("got avatar %q, want empty", avatar)
		}
		db.Close()
	}
}

func TestAvatarUploadFormatsCropAndMetadataStrip(t *testing.T) {
	s, r := avatarTestServer(t)

	webpBytes, err := base64.StdEncoding.DecodeString("UklGRh4AAABXRUJQVlA4TBEAAAAvD8ACAAdQs4qUuf+BiOh/AAA=")
	if err != nil {
		t.Fatalf("decode webp fixture: %v", err)
	}

	widePNG := encodePNG(t, makeRectImage(400, 200, func(x, y int) color.NRGBA {
		if x >= 100 && x < 300 {
			return color.NRGBA{30, 180, 60, 255}
		}
		return color.NRGBA{200, 30, 30, 255}
	}))

	gpsMarker := "SECRET_GPS_LAT_LON_EXIF_MARKER"
	jpgWithExif := encodeJPEGWithExif(t, makeRectImage(120, 240, func(x, y int) color.NRGBA {
		if y >= 60 && y < 180 {
			return color.NRGBA{40, 80, 210, 255}
		}
		return color.NRGBA{230, 230, 40, 255}
	}), 1, false, gpsMarker)

	animGIF := encodeAnimatedGIF(t)

	avatarPattern := regexp.MustCompile(`^/api/media/av_[0-9a-f]{16}\.png$`)

	cases := []struct {
		name     string
		filename string
		data     []byte
		checkPx  func(t *testing.T, img *image.NRGBA)
	}{
		{
			name:     "wide-png-center-crop",
			filename: "wide.png",
			data:     widePNG,
			checkPx: func(t *testing.T, img *image.NRGBA) {
				c := img.NRGBAAt(128, 128)
				if c.G < 160 || c.R > 60 {
					t.Fatalf("center pixel not green: %+v", c)
				}
				edge := img.NRGBAAt(4, 128)
				if edge.G < 160 || edge.R > 60 {
					t.Fatalf("left edge should be cropped green region, got %+v", edge)
				}
			},
		},
		{
			name:     "tall-jpeg-exif-strip",
			filename: "photo.jpg",
			data:     jpgWithExif,
			checkPx: func(t *testing.T, img *image.NRGBA) {
				c := img.NRGBAAt(128, 128)
				if c.B < 180 || c.R > 80 {
					t.Fatalf("center pixel not blue: %+v", c)
				}
			},
		},
		{
			name:     "webp",
			filename: "pic.webp",
			data:     webpBytes,
		},
		{
			name:     "animated-gif-first-frame",
			filename: "anim.gif",
			data:     animGIF,
			checkPx: func(t *testing.T, img *image.NRGBA) {
				c := img.NRGBAAt(128, 128)
				if c.R < 180 || c.B > 80 {
					t.Fatalf("expected first frame red, got %+v", c)
				}
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := putAvatarReq(t, s, r, "bob", tc.filename, tc.data)
			if w.Code != http.StatusOK {
				t.Fatalf("upload %s: got %d %s", tc.name, w.Code, w.Body.String())
			}
			var u User
			if err := json.Unmarshal(w.Body.Bytes(), &u); err != nil {
				t.Fatalf("decode user: %v", err)
			}
			if !avatarPattern.MatchString(u.Avatar) {
				t.Fatalf("unexpected avatar url %q", u.Avatar)
			}

			mediaPath := strings.Replace(u.Avatar, "/api/media/", "/api/v1/media/", 1)
			req := httptest.NewRequest(http.MethodGet, mediaPath, nil)
			req.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
			dl := httptest.NewRecorder()
			r.ServeHTTP(dl, req)
			if dl.Code != http.StatusOK {
				t.Fatalf("get avatar media: got %d", dl.Code)
			}
			if got := dl.Header().Get("Content-Type"); got != "image/png" {
				t.Fatalf("content-type: got %q, want image/png", got)
			}
			if got := dl.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("nosniff: got %q", got)
			}
			if got := dl.Header().Get("Cache-Control"); got != "private, max-age=31536000, immutable" {
				t.Fatalf("cache-control: got %q", got)
			}
			if bytes.Contains(dl.Body.Bytes(), []byte(gpsMarker)) || bytes.Contains(dl.Body.Bytes(), []byte("Exif")) {
				t.Fatalf("output PNG still contains EXIF metadata")
			}
			img := decodePNG(t, dl.Body.Bytes())
			if img.Bounds().Dx() != avatarOutputSize || img.Bounds().Dy() != avatarOutputSize {
				t.Fatalf("got dims %dx%d, want %dx%d", img.Bounds().Dx(), img.Bounds().Dy(), avatarOutputSize, avatarOutputSize)
			}
			if tc.checkPx != nil {
				tc.checkPx(t, img)
			}
		})
	}
}

func TestAvatarExifOrientations(t *testing.T) {
	red := color.NRGBA{230, 30, 30, 255}
	green := color.NRGBA{30, 210, 30, 255}
	blue := color.NRGBA{30, 60, 230, 255}
	white := color.NRGBA{235, 235, 235, 255}

	upright := makeRectImage(64, 64, func(x, y int) color.NRGBA {
		switch {
		case x < 32 && y < 32:
			return red
		case x >= 32 && y < 32:
			return green
		case x < 32 && y >= 32:
			return blue
		default:
			return white
		}
	})

	inverseOrient := map[int]int{
		1: 1,
		2: 2,
		3: 3,
		4: 4,
		5: 5,
		6: 8,
		7: 7,
		8: 6,
	}

	isClose := func(got, want color.NRGBA) bool {
		diff := func(a, b uint8) int {
			d := int(a) - int(b)
			if d < 0 {
				return -d
			}
			return d
		}
		return diff(got.R, want.R) < 40 && diff(got.G, want.G) < 40 && diff(got.B, want.B) < 40
	}

	for orient := 1; orient <= 8; orient++ {
		for _, bigEndian := range []bool{false, true} {
			stored := applyExifOrientation(upright, inverseOrient[orient])
			jpg := encodeJPEGWithExif(t, stored, uint16(orient), bigEndian, "")
			out, err := processAvatarImage(jpg)
			if err != nil {
				t.Fatalf("orient=%d be=%v: %v", orient, bigEndian, err)
			}
			img := decodePNG(t, out)
			checks := []struct {
				label string
				x, y  int
				want  color.NRGBA
			}{
				{"TL", 64, 64, red},
				{"TR", 192, 64, green},
				{"BL", 64, 192, blue},
				{"BR", 192, 192, white},
			}
			for _, ch := range checks {
				got := img.NRGBAAt(ch.x, ch.y)
				if !isClose(got, ch.want) {
					t.Fatalf("orient=%d be=%v %s: got %+v, want ~%+v", orient, bigEndian, ch.label, got, ch.want)
				}
			}
		}
	}
}

func TestAvatarRejectionsAndLargeAllowedOver1MB(t *testing.T) {
	s, r := avatarTestServer(t)

	badCases := []struct {
		name     string
		filename string
		data     []byte
		wantCode int
	}{
		{"svg", "avatar.svg", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), http.StatusBadRequest},
		{"html", "avatar.png", []byte("<html><body>nope</body></html>"), http.StatusBadRequest},
		{"text", "avatar.txt", []byte("not an image"), http.StatusBadRequest},
		{"empty", "empty.png", []byte{}, http.StatusBadRequest},
		{"corrupt-png", "bad.png", []byte("\x89PNG\r\n\x1a\nnotvalid"), http.StatusBadRequest},
		{"bomb-dims", "bomb.png", makeBombPNGHeader(t, 10000, 10000), http.StatusBadRequest},
		{"oversized", "huge.png", bytes.Repeat([]byte{0x89}, int(maxAvatarUploadBytes)+1024), http.StatusRequestEntityTooLarge},
	}

	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			w := putAvatarReq(t, s, r, "bob", tc.filename, tc.data)
			if w.Code != tc.wantCode {
				t.Fatalf("%s: got %d %s, want %d", tc.name, w.Code, w.Body.String(), tc.wantCode)
			}
		})
	}

	var seed uint32 = 0x12345678
	largeImg := image.NewNRGBA(image.Rect(0, 0, 700, 700))
	for i := 0; i < len(largeImg.Pix); i += 4 {
		seed ^= seed << 13
		seed ^= seed >> 17
		seed ^= seed << 5
		largeImg.Pix[i] = uint8(seed)
		largeImg.Pix[i+1] = uint8(seed >> 8)
		largeImg.Pix[i+2] = uint8(seed >> 16)
		largeImg.Pix[i+3] = 255
	}
	largePNG := encodePNG(t, largeImg)
	if len(largePNG) <= maxJSONBody {
		t.Fatalf("expected test PNG > 1 MB, got %d bytes", len(largePNG))
	}
	w := putAvatarReq(t, s, r, "bob", "large.png", largePNG)
	if w.Code != http.StatusOK {
		t.Fatalf("avatar > 1MB should bypass limitJSONBody: got %d %s", w.Code, w.Body.String())
	}
}

func TestAvatarPresenceSyncDeleteOrphanCleanupAndBot(t *testing.T) {
	s, r := avatarTestServer(t)

	c := &client{hub: s.hub, userID: 1, username: "ana", send: make(chan []byte, 16)}
	s.hub.register(c)
	defer s.hub.unregister(c)
	<-c.send

	pngA := encodePNG(t, makeRectImage(32, 32, func(x, y int) color.NRGBA {
		return color.NRGBA{200, 80, 40, 255}
	}))
	pngB := encodePNG(t, makeRectImage(32, 32, func(x, y int) color.NRGBA {
		return color.NRGBA{40, 140, 200, 255}
	}))

	w := putAvatarReq(t, s, r, "ana", "a.png", pngA)
	if w.Code != http.StatusOK {
		t.Fatalf("ana upload: %d %s", w.Code, w.Body.String())
	}
	var anaUser User
	if err := json.Unmarshal(w.Body.Bytes(), &anaUser); err != nil {
		t.Fatalf("decode ana: %v", err)
	}
	fileA := strings.TrimPrefix(anaUser.Avatar, "/api/media/")

	var ev event
	if err := json.Unmarshal(<-c.send, &ev); err != nil || ev.Type != "presence" {
		t.Fatalf("expected presence broadcast on set avatar, got %+v", ev)
	}
	found := false
	for _, ru := range ev.Roster {
		if ru.Username == "ana" && ru.Avatar == anaUser.Avatar {
			found = true
		}
	}
	if !found {
		t.Fatalf("ana avatar missing from presence roster: %+v", ev.Roster)
	}

	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	meReq.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("ana")})
	meW := httptest.NewRecorder()
	r.ServeHTTP(meW, meReq)
	if !strings.Contains(meW.Body.String(), `"avatar":"`+anaUser.Avatar+`"`) {
		t.Fatalf("GET /me missing avatar: %s", meW.Body.String())
	}

	usersReq := httptest.NewRequest(http.MethodGet, "/api/v1/users", nil)
	usersReq.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("bob")})
	usersW := httptest.NewRecorder()
	r.ServeHTTP(usersW, usersReq)
	if !strings.Contains(usersW.Body.String(), `"avatar":"`+anaUser.Avatar+`"`) {
		t.Fatalf("GET /users missing avatar: %s", usersW.Body.String())
	}

	s.removeOrphanedMedia(map[string]bool{fileA: true})
	if _, err := os.Stat(filepath.Join(s.cfg.MediaDir, fileA)); err != nil {
		t.Fatalf("removeOrphanedMedia deleted referenced avatar %s: %v", fileA, err)
	}

	w = putAvatarReq(t, s, r, "bob", "a-copy.png", pngA)
	if w.Code != http.StatusOK {
		t.Fatalf("bob upload same image: %d %s", w.Code, w.Body.String())
	}
	<-c.send

	w = putAvatarReq(t, s, r, "ana", "b.png", pngB)
	if w.Code != http.StatusOK {
		t.Fatalf("ana replace avatar: %d %s", w.Code, w.Body.String())
	}
	var anaReplaced User
	_ = json.Unmarshal(w.Body.Bytes(), &anaReplaced)
	fileB := strings.TrimPrefix(anaReplaced.Avatar, "/api/media/")
	<-c.send

	if _, err := os.Stat(filepath.Join(s.cfg.MediaDir, fileA)); err != nil {
		t.Fatalf("shared avatar %s was deleted while bob still references it", fileA)
	}

	delBob := httptest.NewRequest(http.MethodDelete, "/api/v1/me/avatar", nil)
	delBob.AddCookie(&http.Cookie{Name: cookieName, Value: s.sign("bob")})
	delBobW := httptest.NewRecorder()
	r.ServeHTTP(delBobW, delBob)
	if delBobW.Code != http.StatusOK || strings.Contains(delBobW.Body.String(), `"avatar"`) {
		t.Fatalf("delete bob avatar: %d %s", delBobW.Code, delBobW.Body.String())
	}
	if err := json.Unmarshal(<-c.send, &ev); err != nil || ev.Type != "presence" {
		t.Fatalf("expected presence broadcast on delete avatar, got %+v", ev)
	}
	for _, ru := range ev.Roster {
		if ru.Username == "bob" && ru.Avatar != "" {
			t.Fatalf("bob avatar should be empty in roster, got %q", ru.Avatar)
		}
	}
	if _, err := os.Stat(filepath.Join(s.cfg.MediaDir, fileA)); !os.IsNotExist(err) {
		t.Fatalf("unreferenced avatar %s was not cleaned up", fileA)
	}
	if _, err := os.Stat(filepath.Join(s.cfg.MediaDir, fileB)); err != nil {
		t.Fatalf("ana avatar %s should still exist: %v", fileB, err)
	}

	botTok, err := createBotToken(s.db, "avatarbot")
	if err != nil {
		t.Fatalf("createBotToken: %v", err)
	}
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, _ := mw.CreateFormFile("file", "bot.png")
	_, _ = part.Write(pngB)
	_ = mw.Close()
	botReq := httptest.NewRequest(http.MethodPut, "/api/v1/me/avatar", &buf)
	botReq.Header.Set("Content-Type", mw.FormDataContentType())
	botReq.Header.Set("Authorization", "Bearer "+botTok)
	botW := httptest.NewRecorder()
	r.ServeHTTP(botW, botReq)
	if botW.Code != http.StatusOK || !strings.Contains(botW.Body.String(), `"avatar":"/api/media/av_`) {
		t.Fatalf("bot avatar upload: %d %s", botW.Code, botW.Body.String())
	}
	<-c.send
}

func TestSettingsShowAvatarsSynced(t *testing.T) {
	s, r, _ := prefsServer(t)
	s.prefs(t, r, "ana", "PATCH", "/api/settings", `{"showAvatars":true}`)
	got := s.prefs(t, r, "ana", "GET", "/api/settings", "").Settings
	if got["showAvatars"] != true {
		t.Fatalf("showAvatars = %v, want true", got["showAvatars"])
	}
	s.want(t, r, 400, "ana", "PATCH", "/api/settings", `{"showAvatars":"yes"}`)
}
