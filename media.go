package main

import (
	"errors"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
)

const maxMultipartOverhead int64 = 64 << 10

var mediaExt = map[string]string{
	"image/png":  ".png",
	"image/jpeg": ".jpg",
	"image/gif":  ".gif",
	"image/webp": ".webp",
	"video/mp4":  ".mp4",
	"video/webm": ".webm",
}

var (
	mediaName = regexp.MustCompile(`^[A-Za-z0-9_-]+(?:\.[a-z0-9]{1,16}){1,2}$`)
	extPart   = regexp.MustCompile(`^[a-z0-9]{1,16}$`)
)

func inlineMediaExt(ext string) bool {
	switch ext {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4", ".webm":
		return true
	default:
		return false
	}
}

func uploadExt(filename string, head []byte) string {
	if ext, ok := mediaExt[http.DetectContentType(head)]; ok {
		return ext
	}
	base := filepath.Base(strings.ReplaceAll(filename, "\\", "/"))
	lower := strings.ToLower(strings.TrimSpace(base))
	ext := filepath.Ext(lower)
	if ext == "" || ext == lower {
		return ".bin"
	}
	part := strings.TrimPrefix(ext, ".")
	if !extPart.MatchString(part) || inlineMediaExt(ext) {
		return ".bin"
	}
	stem := strings.TrimSuffix(lower, ext)
	if strings.HasSuffix(stem, ".tar") && stem != ".tar" {
		switch part {
		case "gz", "bz2", "xz", "zst", "lz", "lz4", "br":
			return ".tar." + part
		}
	}
	return ext
}

func uploadLimitMessage(limit int64) string {
	if limit >= 1<<20 && limit%(1<<20) == 0 {
		return fmt.Sprintf("file is larger than %d MB", limit>>20)
	}
	if limit >= 1<<20 {
		return fmt.Sprintf("file is larger than %.1f MB", float64(limit)/(1<<20))
	}
	if limit >= 1<<10 {
		return fmt.Sprintf("file is larger than %d KB", limit>>10)
	}
	return fmt.Sprintf("file is larger than %d bytes", limit)
}

func (s *Server) handleUpload(c *gin.Context) {
	limit := s.maxUpload()
	maxBody := limit
	if maxBody <= math.MaxInt64-maxMultipartOverhead {
		maxBody += maxMultipartOverhead
	} else {
		maxBody = math.MaxInt64
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBody)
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
				c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": uploadLimitMessage(limit)})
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
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
		return
	}
	defer part.Close()

	readCap := limit
	if readCap < math.MaxInt64 {
		readCap++
	}
	lr := io.LimitReader(part, readCap)
	head := make([]byte, 512)
	n, err := io.ReadFull(lr, head)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": uploadLimitMessage(limit)})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
		return
	}
	if int64(n) > limit {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": uploadLimitMessage(limit)})
		return
	}

	ext := uploadExt(part.FileName(), head[:n])
	dst, err := os.CreateTemp(s.cfg.MediaDir, ".upload-*")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	tmpPath := dst.Name()
	cleanup := func() {
		_ = dst.Close()
		_ = os.Remove(tmpPath)
	}
	if n > 0 {
		if _, err := dst.Write(head[:n]); err != nil {
			cleanup()
			c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
			return
		}
	}
	written, err := io.Copy(dst, lr)
	if err != nil {
		cleanup()
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": uploadLimitMessage(limit)})
			return
		}
		if errors.Is(err, io.ErrUnexpectedEOF) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	if int64(n)+written > limit {
		cleanup()
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": uploadLimitMessage(limit)})
		return
	}
	if err := dst.Chmod(0o644); err != nil {
		cleanup()
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	if err := dst.Close(); err != nil {
		_ = os.Remove(tmpPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	name := randToken() + ext
	dstPath := filepath.Join(s.cfg.MediaDir, name)
	if err := os.Rename(tmpPath, dstPath); err != nil {
		_ = os.Remove(tmpPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"url": "/api/media/" + name})
}

func (s *Server) handleMedia(c *gin.Context) {
	name := c.Param("name")
	if !mediaName.MatchString(name) {
		c.Status(http.StatusNotFound)
		return
	}
	f, err := os.Open(filepath.Join(s.cfg.MediaDir, name))
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		c.Status(http.StatusNotFound)
		return
	}
	head := make([]byte, 512)
	n, err := io.ReadFull(f, head)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		c.Status(http.StatusInternalServerError)
		return
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		c.Status(http.StatusInternalServerError)
		return
	}
	c.Header("X-Content-Type-Options", "nosniff")
	detected := http.DetectContentType(head[:n])
	if _, ok := mediaExt[detected]; ok && inlineMediaExt(filepath.Ext(name)) {
		c.Header("Content-Type", detected)
	} else {
		c.Header("Content-Type", "application/octet-stream")
		c.Header("Content-Disposition", "attachment")
	}
	http.ServeContent(c.Writer, c.Request, name, info.ModTime(), f)
}
