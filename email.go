package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/mail"
	"strings"
	"time"
)

const (
	defaultResendBaseURL = "https://api.resend.com"
	resendHTTPTimeout    = 10 * time.Second
	maxEmailLen          = 254
)

type mailer struct {
	apiKey  string
	from    string
	baseURL string
	client  *http.Client
}

func newMailer(apiKey, from string) *mailer {
	apiKey = strings.TrimSpace(apiKey)
	from = strings.TrimSpace(from)
	if apiKey == "" || from == "" {
		return nil
	}
	return &mailer{
		apiKey:  apiKey,
		from:    from,
		baseURL: defaultResendBaseURL,
		client:  &http.Client{Timeout: resendHTTPTimeout},
	}
}

func (m *mailer) enabled() bool {
	return m != nil && m.apiKey != "" && m.from != ""
}

type resendEmailRequest struct {
	From    string   `json:"from"`
	To      []string `json:"to"`
	Subject string   `json:"subject"`
	Text    string   `json:"text"`
	HTML    string   `json:"html,omitempty"`
}

func (m *mailer) send(ctx context.Context, to, subject, text, htmlBody string) (string, error) {
	if !m.enabled() {
		return "", errors.New("email is not configured")
	}
	baseURL := strings.TrimRight(m.baseURL, "/")
	if baseURL == "" {
		baseURL = defaultResendBaseURL
	}
	client := m.client
	if client == nil {
		client = &http.Client{Timeout: resendHTTPTimeout}
	}
	payload, err := json.Marshal(resendEmailRequest{
		From:    m.from,
		To:      []string{to},
		Subject: subject,
		Text:    text,
		HTML:    htmlBody,
	})
	if err != nil {
		return "", fmt.Errorf("encode email: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/emails", bytes.NewReader(payload))
	if err != nil {
		return "", fmt.Errorf("build resend request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+m.apiKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "irvc")

	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("resend request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return "", fmt.Errorf("read resend response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var apiErr struct {
			Message string `json:"message"`
			Name    string `json:"name"`
		}
		if json.Unmarshal(body, &apiErr) == nil && apiErr.Message != "" {
			return "", fmt.Errorf("resend error (%d): %s", resp.StatusCode, apiErr.Message)
		}
		return "", fmt.Errorf("resend error (%d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var out struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return "", fmt.Errorf("decode resend response: %w", err)
	}
	return out.ID, nil
}

func (m *mailer) sendRecoveryCode(ctx context.Context, to, username, code string, ttl time.Duration) error {
	mins := max(1, int(ttl/time.Minute))
	subject := "irvc account recovery code"
	text := fmt.Sprintf(
		"Account recovery was requested for %s.\n\nRecovery code: %s\n\nEnter this code in irvc to set a new password. It expires in %d minutes and can only be used once.\n\nIf you did not request this, you can ignore this email.\n",
		username, code, mins,
	)
	htmlBody := fmt.Sprintf(
		"<p>Account recovery was requested for <strong>%s</strong>.</p><p>Recovery code: <code style=\"font-family:monospace;font-size:16px;letter-spacing:1px\">%s</code></p><p>Enter this code in irvc to set a new password. It expires in %d minutes and can only be used once.</p><p>If you did not request this, you can ignore this email.</p>",
		html.EscapeString(username), html.EscapeString(code), mins,
	)
	_, err := m.send(ctx, to, subject, text, htmlBody)
	return err
}

func (m *mailer) sendTestEmail(ctx context.Context, to string) (string, error) {
	subject := "irvc test email"
	text := "This is a test email from irvc confirming that Resend email delivery is working for account recovery.\n"
	htmlBody := "<p>This is a test email from <strong>irvc</strong> confirming that Resend email delivery is working for account recovery.</p>"
	return m.send(ctx, to, subject, text, htmlBody)
}

func normalizeEmail(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > maxEmailLen {
		return "", errors.New("invalid email address")
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return "", errors.New("invalid email address")
	}
	addr, err := mail.ParseAddress(trimmed)
	if err != nil || addr.Name != "" || addr.Address != trimmed {
		return "", errors.New("invalid email address")
	}
	local, domain, ok := strings.Cut(addr.Address, "@")
	if !ok || local == "" || domain == "" || !strings.Contains(domain, ".") || strings.HasPrefix(domain, ".") || strings.HasSuffix(domain, ".") || strings.Contains(domain, "..") {
		return "", errors.New("invalid email address")
	}
	return strings.ToLower(addr.Address), nil
}

func runEmailCommand(cfg *Config, args []string, out io.Writer) error {
	return runEmailCommandWithMailer(cfg, nil, args, out)
}

func runEmailCommandWithMailer(cfg *Config, m *mailer, args []string, out io.Writer) error {
	if len(args) == 0 {
		return errors.New("usage: irvc email test <to>")
	}
	switch args[0] {
	case "test":
		if len(args) != 2 {
			return errors.New("usage: irvc email test <to>")
		}
		to, err := normalizeEmail(args[1])
		if err != nil {
			return fmt.Errorf("invalid recipient email %q", args[1])
		}
		if m == nil {
			if strings.TrimSpace(cfg.ResendAPIKey) == "" {
				return errors.New("IRVC_RESEND_API_KEY is required")
			}
			if strings.TrimSpace(cfg.EmailFrom) == "" {
				return errors.New("IRVC_EMAIL_FROM or --email-from is required")
			}
			m = newMailer(cfg.ResendAPIKey, cfg.EmailFrom)
		}
		id, err := m.sendTestEmail(context.Background(), to)
		if err != nil {
			return err
		}
		if id != "" {
			fmt.Fprintf(out, "sent test email to %s (id: %s)\n", to, id)
		} else {
			fmt.Fprintf(out, "sent test email to %s\n", to)
		}
		return nil
	default:
		return fmt.Errorf("unknown email subcommand %q: use test", args[0])
	}
}
