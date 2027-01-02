package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"image"
	"image/draw"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"

	"github.com/gin-gonic/gin"
	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	maxAvatarUploadBytes int64 = 8 << 20
	maxAvatarDim               = 4096
	maxAvatarPixels            = 16_000_000
	avatarOutputSize           = 256
)

var (
	errAvatarUnsupported = errors.New("unsupported image type (use png, jpg, gif, or webp)")
	errAvatarInvalid     = errors.New("invalid or unreadable image")
	errAvatarDimensions  = errors.New("image dimensions are too large")
)

func avatarURL(name string) string {
	if name == "" {
		return ""
	}
	return "/api/media/" + name
}

func isAllowedAvatarMIME(ct string) bool {
	switch ct {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return true
	default:
		return false
	}
}

func isAllowedAvatarFormat(format string) bool {
	switch format {
	case "png", "jpeg", "gif", "webp":
		return true
	default:
		return false
	}
}

func readJPEGExifOrientation(data []byte) int {
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return 1
	}
	i := 2
	for i < len(data) {
		if data[i] != 0xFF {
			return 1
		}
		for i < len(data) && data[i] == 0xFF {
			i++
		}
		if i >= len(data) {
			return 1
		}
		marker := data[i]
		i++
		if marker == 0xD9 || marker == 0xDA {
			return 1
		}
		if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) {
			continue
		}
		if i+2 > len(data) {
			return 1
		}
		segLen := int(binary.BigEndian.Uint16(data[i : i+2]))
		if segLen < 2 || i+segLen > len(data) {
			return 1
		}
		if marker == 0xE1 {
			if orient := parseExifOrientation(data[i+2 : i+segLen]); orient != 0 {
				return orient
			}
		}
		i += segLen
	}
	return 1
}

func parseExifOrientation(seg []byte) int {
	if len(seg) < 14 || !bytes.Equal(seg[:6], []byte("Exif\x00\x00")) {
		return 0
	}
	tiff := seg[6:]
	var order binary.ByteOrder
	switch {
	case tiff[0] == 'I' && tiff[1] == 'I':
		order = binary.LittleEndian
	case tiff[0] == 'M' && tiff[1] == 'M':
		order = binary.BigEndian
	default:
		return 0
	}
	if order.Uint16(tiff[2:4]) != 0x002A {
		return 0
	}
	ifdOff := int(order.Uint32(tiff[4:8]))
	if ifdOff < 8 || ifdOff+2 > len(tiff) {
		return 0
	}
	count := int(order.Uint16(tiff[ifdOff : ifdOff+2]))
	for k := 0; k < count; k++ {
		off := ifdOff + 2 + k*12
		if off+12 > len(tiff) {
			break
		}
		tag := order.Uint16(tiff[off : off+2])
		typ := order.Uint16(tiff[off+2 : off+4])
		cnt := order.Uint32(tiff[off+4 : off+8])
		if tag == 0x0112 && typ == 3 && cnt == 1 {
			val := int(order.Uint16(tiff[off+8 : off+10]))
			if val >= 1 && val <= 8 {
				return val
			}
			return 1
		}
	}
	return 0
}

func toNRGBA(img image.Image) *image.NRGBA {
	if nrgba, ok := img.(*image.NRGBA); ok && nrgba.Bounds().Min == (image.Point{}) {
		return nrgba
	}
	b := img.Bounds()
	dst := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(dst, dst.Bounds(), img, b.Min, draw.Src)
	return dst
}

func applyExifOrientation(src *image.NRGBA, orient int) *image.NRGBA {
	if orient <= 1 || orient > 8 {
		return src
	}
	w := src.Bounds().Dx()
	h := src.Bounds().Dy()
	var dst *image.NRGBA
	if orient >= 5 {
		dst = image.NewNRGBA(image.Rect(0, 0, h, w))
	} else {
		dst = image.NewNRGBA(image.Rect(0, 0, w, h))
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var dx, dy int
			switch orient {
			case 2:
				dx, dy = w-1-x, y
			case 3:
				dx, dy = w-1-x, h-1-y
			case 4:
				dx, dy = x, h-1-y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = h-1-y, x
			case 7:
				dx, dy = h-1-y, w-1-x
			case 8:
				dx, dy = y, w-1-x
			}
			so := src.PixOffset(x, y)
			do := dst.PixOffset(dx, dy)
			copy(dst.Pix[do:do+4], src.Pix[so:so+4])
		}
	}
	return dst
}

func processAvatarImage(raw []byte) ([]byte, error) {
	if len(raw) == 0 {
		return nil, errAvatarInvalid
	}
	if !isAllowedAvatarMIME(http.DetectContentType(raw)) {
		return nil, errAvatarUnsupported
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, errAvatarInvalid
	}
	if !isAllowedAvatarFormat(format) {
		return nil, errAvatarUnsupported
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxAvatarDim || cfg.Height > maxAvatarDim || int64(cfg.Width)*int64(cfg.Height) > maxAvatarPixels {
		return nil, errAvatarDimensions
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, errAvatarInvalid
	}
	norm := toNRGBA(img)
	if format == "jpeg" {
		norm = applyExifOrientation(norm, readJPEGExifOrientation(raw))
	}
	w := norm.Bounds().Dx()
	h := norm.Bounds().Dy()
	side := min(w, h)
	x0 := (w - side) / 2
	y0 := (h - side) / 2
	crop := image.Rect(x0, y0, x0+side, y0+side)

	dst := image.NewNRGBA(image.Rect(0, 0, avatarOutputSize, avatarOutputSize))
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), norm, crop, xdraw.Src, nil)

	var out bytes.Buffer
	if err := png.Encode(&out, dst); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func (s *Server) handleSetAvatar(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxAvatarUploadBytes+maxMultipartOverhead)
	mr, err := c.Request.MultipartReader()
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
		return
	}
	var part *multipart.Part
	for {
		p, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			var tooBig *http.MaxBytesError
			if errors.As(err, &tooBig) {
				c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": uploadLimitMessage(maxAvatarUploadBytes)})
				return
			}
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
			return
		}
		if p.FormName() == "file" {
			part = p
			break
		}
		_ = p.Close()
	}
	if part == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "missing file"})
		return
	}
	defer part.Close()

	raw, err := io.ReadAll(io.LimitReader(part, maxAvatarUploadBytes+1))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": uploadLimitMessage(maxAvatarUploadBytes)})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
		return
	}
	if int64(len(raw)) > maxAvatarUploadBytes {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": uploadLimitMessage(maxAvatarUploadBytes)})
		return
	}

	encoded, err := processAvatarImage(raw)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	sum := sha256.Sum256(encoded)
	name := "av_" + hex.EncodeToString(sum[:8]) + ".png"

	tmp, err := os.CreateTemp(s.cfg.MediaDir, ".avatar-*")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(encoded); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	if err := tmp.Chmod(0o644); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	dstPath := filepath.Join(s.cfg.MediaDir, name)
	if err := os.Rename(tmpPath, dstPath); err != nil {
		_ = os.Remove(tmpPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}

	user := c.MustGet("user").(User)
	var oldAvatar string
	_ = s.db.QueryRow(`SELECT avatar FROM users WHERE id = ?`, user.ID).Scan(&oldAvatar)
	if _, err := s.db.Exec(`UPDATE users SET avatar = ? WHERE id = ?`, name, user.ID); err != nil {
		s.removeOrphanedMedia(map[string]bool{name: true})
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if oldAvatar != "" && oldAvatar != name {
		s.removeOrphanedMedia(map[string]bool{oldAvatar: true})
	}
	user.Avatar = avatarURL(name)
	if s.hub != nil {
		s.hub.broadcastPresence()
	}
	c.JSON(http.StatusOK, user)
}

func (s *Server) handleDeleteAvatar(c *gin.Context) {
	user := c.MustGet("user").(User)
	var oldAvatar string
	_ = s.db.QueryRow(`SELECT avatar FROM users WHERE id = ?`, user.ID).Scan(&oldAvatar)
	if _, err := s.db.Exec(`UPDATE users SET avatar = '' WHERE id = ?`, user.ID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "db"})
		return
	}
	if oldAvatar != "" {
		s.removeOrphanedMedia(map[string]bool{oldAvatar: true})
	}
	user.Avatar = ""
	if s.hub != nil {
		s.hub.broadcastPresence()
	}
	c.JSON(http.StatusOK, user)
}
