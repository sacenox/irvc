package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
)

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
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, s.cfg.MaxUpload)
	file, err := c.FormFile("file")
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{
				"error": uploadLimitMessage(s.cfg.MaxUpload),
			})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid upload"})
		return
	}
	f, err := file.Open()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "open"})
		return
	}
	defer f.Close()
	head := make([]byte, 512)
	n, err := io.ReadFull(f, head)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "read"})
		return
	}
	ext := uploadExt(file.Filename, head[:n])
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "read"})
		return
	}
	name := randToken() + ext
	dstPath := filepath.Join(s.cfg.MediaDir, name)
	dst, err := os.Create(dstPath)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	if _, err := io.Copy(dst, f); err != nil {
		dst.Close()
		_ = os.Remove(dstPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write"})
		return
	}
	if err := dst.Close(); err != nil {
		_ = os.Remove(dstPath)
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
