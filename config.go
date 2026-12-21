package main

import (
	"os"
	"slices"
	"strconv"
	"strings"
)

const defaultMaxUpload int64 = 64 << 20

type Config struct {
	ListenAddr    string
	DBPath        string
	SessionSecret string
	LiveKitURL    string
	LiveKitKey    string
	LiveKitSecret string
	MediaDir      string
	EmojiDir      string
	CustomEmojis  bool
	MaxUpload     int64
	GiphyKey      string
	ResendAPIKey  string
	EmailFrom     string
	TrustedUsers  []string
}

func LoadConfig() *Config {
	return &Config{
		ListenAddr:    env("IRVC_LISTEN_ADDR", ":8080"),
		DBPath:        env("IRVC_DB_PATH", "irvc.db"),
		SessionSecret: env("IRVC_SESSION_SECRET", ""),
		LiveKitURL:    env("IRVC_LIVEKIT_URL", ""),
		LiveKitKey:    env("IRVC_LIVEKIT_API_KEY", ""),
		LiveKitSecret: env("IRVC_LIVEKIT_SECRET", ""),
		MediaDir:      env("IRVC_MEDIA_DIR", "media"),
		EmojiDir:      env("IRVC_EMOJI_DIR", "emojis"),
		CustomEmojis:  envBool("IRVC_CUSTOM_EMOJIS", true),
		MaxUpload:     envInt("IRVC_MAX_UPLOAD", defaultMaxUpload),
		GiphyKey:      os.Getenv("IRVC_GIPHY_API_KEY"),
		ResendAPIKey:  strings.TrimSpace(os.Getenv("IRVC_RESEND_API_KEY")),
		EmailFrom:     strings.TrimSpace(env("IRVC_EMAIL_FROM", "")),
		TrustedUsers:  envList("IRVC_TRUSTED_USERS"),
	}
}

func (c *Config) emailEnabled() bool {
	return strings.TrimSpace(c.ResendAPIKey) != "" && strings.TrimSpace(c.EmailFrom) != ""
}

func (c *Config) trusted(username string) bool {
	return len(c.TrustedUsers) == 0 || slices.Contains(c.TrustedUsers, username)
}

func envList(key string) []string {
	var list []string
	for _, v := range strings.Split(os.Getenv(key), ",") {
		if v = strings.TrimSpace(v); v != "" {
			list = append(list, v)
		}
	}
	return list
}

func envInt(key string, def int64) int64 {
	v, err := strconv.ParseInt(os.Getenv(key), 10, 64)
	if err != nil || v <= 0 {
		return def
	}
	return v
}

func envBool(key string, def bool) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	switch v {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return def
	}
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
