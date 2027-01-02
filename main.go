package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const currentAPIVersion = 1

type Server struct {
	cfg             *Config
	db              *sql.DB
	hub             *hub
	previews        *previewer
	mailer          *mailer
	loginLimiter    *rateLimiter
	claimLimiter    *rateLimiter
	recoveryLimiter *rateLimiter
	prefsMu         sync.Mutex
}

func usage(fs *flag.FlagSet) func() {
	return func() {
		w := fs.Output()
		fmt.Fprint(w, `irvc - self-hosted WebRTC text and voice chat

Usage:
  irvc [flags]                                   run the server
  irvc [flags] invite                            create an invite and print its token
  irvc [flags] bot create <username>             create a bot user and print a bearer token
  irvc [flags] bot list                          list bot accounts and token counts
  irvc [flags] bot revoke <username>             revoke all tokens for a bot account
  irvc [flags] email test <to>                   send a test email via Resend

Flags:
`)
		printFlags(fs)
		fmt.Fprint(w, `
Secrets are read from the environment only:
  IRVC_SESSION_SECRET     signs sessions (required to run the server)
  IRVC_LIVEKIT_API_KEY    LiveKit API key
  IRVC_LIVEKIT_SECRET     LiveKit API secret
  IRVC_RESEND_API_KEY     Resend API key for account recovery emails

See README.md for details.
`)
	}
}

func printFlags(fs *flag.FlagSet) {
	fs.VisitAll(func(f *flag.Flag) {
		name, usage := flag.UnquoteUsage(f)
		head := "  --" + f.Name
		if name != "" {
			head += " " + name
		}
		if f.DefValue != "" && f.DefValue != "0" {
			usage += fmt.Sprintf(" (default: %s)", f.DefValue)
		}
		fmt.Fprintf(fs.Output(), "%s\n    \t%s\n", head, usage)
	})
}

func main() {
	cfg := LoadConfig()

	fs := flag.NewFlagSet("irvc", flag.ExitOnError)
	fs.Usage = usage(fs)
	fs.StringVar(&cfg.ListenAddr, "listen", cfg.ListenAddr, "IRVC_LISTEN_ADDR, address to listen on")
	fs.StringVar(&cfg.DBPath, "db", cfg.DBPath, "IRVC_DB_PATH, path to the SQLite database")
	fs.StringVar(&cfg.MediaDir, "media-dir", cfg.MediaDir, "IRVC_MEDIA_DIR, directory for uploaded media")
	fs.StringVar(&cfg.EmojiDir, "emoji-dir", cfg.EmojiDir, "IRVC_EMOJI_DIR, directory for vendored custom emoji pack files")
	fs.BoolVar(&cfg.CustomEmojis, "custom-emojis", cfg.CustomEmojis, "IRVC_CUSTOM_EMOJIS, enable custom emojis")
	fs.Int64Var(&cfg.MaxUpload, "max-upload", cfg.MaxUpload, "IRVC_MAX_UPLOAD, max upload size in bytes")
	fs.StringVar(&cfg.LiveKitURL, "livekit-url", cfg.LiveKitURL, "IRVC_LIVEKIT_URL, LiveKit server URL for voice chat")
	fs.StringVar(&cfg.EmailFrom, "email-from", cfg.EmailFrom, "IRVC_EMAIL_FROM, sender address for account recovery emails")
	genSecret := fs.Bool("gen-secret", false, "generate a random session secret, print it and exit")
	fs.Parse(os.Args[1:])

	if *genSecret {
		fmt.Println(randToken())
		return
	}

	cmd := fs.Arg(0)
	if cmd != "" && cmd != "invite" && cmd != "bot" && cmd != "email" {
		fmt.Fprintf(fs.Output(), "unknown command %q\n\n", cmd)
		fs.Usage()
		os.Exit(2)
	}

	if cmd == "email" {
		if err := runEmailCommand(cfg, fs.Args()[1:], os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
		return
	}

	db := OpenDB(cfg.DBPath)
	defer db.Close()

	if cmd == "invite" {
		makeInvite(db)
		return
	}
	if cmd == "bot" {
		if err := runBotCommand(db, fs.Args()[1:], os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
		return
	}
	runServer(cfg, db)
}

func makeInvite(db *sql.DB) {
	token := randToken()
	expires := time.Now().Add(inviteTTL).Unix()
	if _, err := db.Exec(
		`INSERT INTO invites (token, created_by, expires_at) VALUES (?, NULL, ?)`,
		token, expires,
	); err != nil {
		log.Fatalf("create invite: %v", err)
	}
	fmt.Printf("invite token: %s\n", token)
	fmt.Printf("expires:      %s\n", time.Unix(expires, 0).Format(time.RFC3339))
	fmt.Printf("invite url:   /join?token=%s\n", token)
}

func newEngine() *gin.Engine {
	r := gin.New()
	r.Use(gin.LoggerWithFormatter(formatRequestLog), gin.CustomRecoveryWithWriter(nil, logPanic))
	if err := r.SetTrustedProxies([]string{"127.0.0.1", "::1"}); err != nil {
		log.Fatalf("trusted proxies: %v", err)
	}
	return r
}

func runServer(cfg *Config, db *sql.DB) {
	if cfg.SessionSecret == "" {
		log.Fatal("IRVC_SESSION_SECRET is required")
	}
	if err := os.MkdirAll(cfg.MediaDir, 0o755); err != nil {
		log.Fatalf("media dir: %v", err)
	}
	s := &Server{
		cfg:      cfg,
		db:       db,
		hub:      newHub(db),
		previews: newPreviewer(cfg.MediaDir, false),
		mailer:   newMailer(cfg.ResendAPIKey, cfg.EmailFrom),
	}
	_, _ = s.hub.syncInactive(time.Now())
	go s.runInactivitySweep()

	r := newEngine()
	s.mountAPI(r)
	serveFrontend(r)

	addr := cfg.ListenAddr
	log.Printf("irvc listening on %s", addr)
	if err := r.Run(addr); err != nil {
		log.Fatal(err)
	}
}

var inviteTokenPath = regexp.MustCompile(`/invites/[^/?]+`)

func formatRequestLog(p gin.LogFormatterParams) string {
	path, _, _ := strings.Cut(p.Path, "?")
	return fmt.Sprintf("%s | %d | %v | %s | %s %s\n",
		p.TimeStamp.Format("2006/01/02 15:04:05"), p.StatusCode, p.Latency, p.ClientIP, p.Method,
		inviteTokenPath.ReplaceAllString(path, "/invites/***"),
	)
}

func logPanic(c *gin.Context, rec any) {
	log.Printf("panic in %s %s: %v\n%s", c.Request.Method, c.FullPath(), rec, debug.Stack())
	c.AbortWithStatus(http.StatusInternalServerError)
}

const maxJSONBody = 1 << 20

func limitJSONBody(c *gin.Context) {
	if c.Request.ContentLength > maxJSONBody {
		c.AbortWithStatusJSON(http.StatusRequestEntityTooLarge, gin.H{"error": "request body is larger than 1 MB"})
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxJSONBody)
}

func apiHeadersMiddleware(c *gin.Context) {
	c.Header("X-IRVC-API-Version", strconv.Itoa(currentAPIVersion))
	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
	c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-IRVC-Auth")
	c.Header("Access-Control-Expose-Headers", "X-IRVC-API-Version")
	c.Header("Access-Control-Max-Age", "86400")
	if c.Request.Method == http.MethodOptions {
		c.AbortWithStatus(http.StatusNoContent)
		return
	}
	c.Next()
}

func (s *Server) maxUpload() int64 {
	if s.cfg != nil && s.cfg.MaxUpload > 0 {
		return s.cfg.MaxUpload
	}
	return defaultMaxUpload
}

func (s *Server) handleInfo(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"apiVersion":   currentAPIVersion,
		"emailEnabled": s.emailEnabled(),
		"maxUpload":    s.maxUpload(),
	})
}

func (s *Server) registerAPIRoutes(api *gin.RouterGroup) {
	if s.loginLimiter == nil {
		s.loginLimiter = newRateLimiter(10, time.Minute)
	}
	if s.claimLimiter == nil {
		s.claimLimiter = newRateLimiter(10, time.Minute)
	}
	if s.recoveryLimiter == nil {
		s.recoveryLimiter = newRateLimiter(10, time.Minute)
	}

	api.POST("/upload", s.requireAuth, s.handleUpload)
	api.POST("/emojis", s.requireAuth, s.requireTrusted, s.handleCreateEmoji)
	api.PUT("/me/avatar", s.requireAuth, s.handleSetAvatar)

	api.Use(limitJSONBody)
	api.GET("/info", s.handleInfo)
	api.POST("/claim", s.rateLimited(s.claimLimiter), s.handleClaim)
	api.POST("/login", s.rateLimited(s.loginLimiter), s.handleLogin)
	api.POST("/recover/code", s.rateLimited(s.recoveryLimiter), s.handleRecoverWithCode)
	api.POST("/recover/email/request", s.rateLimited(s.recoveryLimiter), s.handleRecoverEmailRequest)
	api.POST("/recover/email/confirm", s.rateLimited(s.recoveryLimiter), s.handleRecoverEmailConfirm)
	api.GET("/invites/:token", s.handleInviteInfo)

	authed := api.Group("", s.requireAuth)
	authed.GET("/me", s.handleMe)
	authed.PATCH("/me/status", s.handleSetStatus)
	authed.DELETE("/me/avatar", s.handleDeleteAvatar)
	authed.GET("/me/recovery", s.handleGetRecovery)
	authed.POST("/me/recovery/code", s.handleRotateRecoveryCode)
	authed.PUT("/me/recovery/email", s.handleSetRecoveryEmail)
	authed.GET("/users", s.handleUsers)
	authed.GET("/settings", s.handleGetSettings)
	authed.PATCH("/settings", s.handleUpdateSettings)
	authed.POST("/settings/import", s.handleImportSettings)
	authed.PATCH("/channels/:id/prefs", s.handleUpdateChannelPrefs)
	authed.POST("/logout", s.handleLogout)
	authed.GET("/channels", s.handleChannels)
	authed.POST("/channels", s.requireTrusted, s.handleCreateChannel)
	authed.PATCH("/channels/:id/topic", s.handleSetTopic)
	authed.DELETE("/channels/:id", s.requireTrusted, s.handleDeleteChannel)
	authed.POST("/dms/:userId", s.handleOpenDM)
	authed.POST("/groups", s.handleCreateGroup)
	authed.POST("/channels/:id/members", s.handleAddMember)
	authed.DELETE("/channels/:id/members", s.handleLeaveGroup)
	authed.GET("/channels/:id/messages", s.handleMessages)
	authed.POST("/channels/:id/messages", s.handleSendMessage)
	authed.GET("/channels/:id/threads", s.handleChannelThreads)
	authed.GET("/messages/:id/thread", s.handleThread)
	authed.POST("/messages/:id/thread/read", s.handleMarkThreadRead)
	authed.POST("/channels/:id/read", s.handleMarkRead)
	authed.GET("/channels/:id/pins", s.handlePins)
	authed.GET("/mentions", s.handleMentions)
	authed.GET("/threads", s.handleThreads)
	authed.GET("/search", s.handleSearch)
	authed.POST("/messages/:id/pin", s.handlePinMessage)
	authed.DELETE("/messages/:id/pin", s.handleUnpinMessage)
	authed.PATCH("/messages/:id", s.handleEditMessage)
	authed.DELETE("/messages/:id", s.handleDeleteMessage)
	authed.DELETE("/messages/:id/preview", s.handleDeletePreview)
	authed.POST("/messages/:id/reactions", s.handleToggleReaction)
	authed.POST("/channels/:id/voice", s.handleVoiceToken)
	authed.POST("/channels/:id/ring", s.handleRing(true))
	authed.DELETE("/channels/:id/ring", s.handleRing(false))
	authed.POST("/invites", s.handleCreateInvite)
	authed.GET("/gifs", s.handleGifs)
	authed.GET("/emojis", s.handleEmojis)
	authed.GET("/emojis/file/:name", s.handleEmojiFile)
	authed.DELETE("/emojis/:name", s.requireTrusted, s.handleDeleteEmoji)
	authed.GET("/media/:name", s.handleMedia)
	authed.GET("/ws", s.handleWS)
}

func (s *Server) mountAPI(r *gin.Engine) {
	s.registerAPIRoutes(r.Group("/api/v1", apiHeadersMiddleware))
	s.registerAPIRoutes(r.Group("/api", apiHeadersMiddleware))
	r.OPTIONS("/api/*path", apiHeadersMiddleware)
}

func (s *Server) runInactivitySweep() {
	ticker := time.NewTicker(inactivityCheck)
	defer ticker.Stop()
	for range ticker.C {
		if n, err := s.hub.syncInactive(time.Now()); err == nil && n > 0 {
			s.hub.broadcastPresence()
		}
	}
}

type frontendBuild struct {
	mu      sync.Mutex
	path    string
	modTime time.Time
	size    int64
	hash    string
}

func newFrontendBuild(indexPath string) *frontendBuild {
	return &frontendBuild{path: indexPath}
}

func (b *frontendBuild) ID() string {
	info, err := os.Stat(b.path)
	if err != nil {
		return ""
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.hash != "" && info.ModTime().Equal(b.modTime) && info.Size() == b.size {
		return b.hash
	}
	data, err := os.ReadFile(b.path)
	if err != nil {
		return b.hash
	}
	sum := sha256.Sum256(data)
	b.modTime = info.ModTime()
	b.size = info.Size()
	b.hash = hex.EncodeToString(sum[:6])
	return b.hash
}

func serveFrontend(r *gin.Engine) {
	index := filepath.Join("web", "dist", "index.html")
	if _, err := os.Stat(index); err != nil {
		return
	}
	assetsDir := filepath.Join("web", "dist", "assets")
	r.GET("/assets/*filepath", func(c *gin.Context) {
		c.Header("Cache-Control", "public, max-age=31536000, immutable")
		http.StripPrefix("/assets/", http.FileServer(http.Dir(assetsDir))).ServeHTTP(c.Writer, c.Request)
	})
	serveIndex := func(c *gin.Context) {
		c.Header("Cache-Control", "no-cache")
		c.File(index)
	}
	r.GET("/", serveIndex)
	r.NoRoute(func(c *gin.Context) {
		if strings.HasPrefix(c.Request.URL.Path, "/api") {
			c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
			return
		}
		serveIndex(c)
	})
}
