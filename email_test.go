package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLoadConfigResendNoFallback(t *testing.T) {
	t.Setenv("RESEND_API_KEY", "re_should_not_be_used")
	t.Setenv("IRVC_RESEND_API_KEY", "")
	t.Setenv("IRVC_EMAIL_FROM", "irvc <noreply@mail.example.com>")

	cfg := LoadConfig()
	if cfg.ResendAPIKey != "" {
		t.Fatalf("expected empty ResendAPIKey when only RESEND_API_KEY is set, got %q", cfg.ResendAPIKey)
	}
	if cfg.emailEnabled() {
		t.Fatal("emailEnabled should be false when IRVC_RESEND_API_KEY is unset")
	}

	t.Setenv("IRVC_RESEND_API_KEY", "re_explicit_key")
	cfg = LoadConfig()
	if cfg.ResendAPIKey != "re_explicit_key" {
		t.Fatalf("unexpected ResendAPIKey: %q", cfg.ResendAPIKey)
	}
	if !cfg.emailEnabled() {
		t.Fatal("emailEnabled should be true when both IRVC_RESEND_API_KEY and IRVC_EMAIL_FROM are set")
	}

	t.Setenv("IRVC_EMAIL_FROM", "")
	cfg = LoadConfig()
	if cfg.emailEnabled() {
		t.Fatal("emailEnabled should be false when IRVC_EMAIL_FROM is unset")
	}
}

func TestMailerSendSuccessAndError(t *testing.T) {
	var gotAuth string
	var gotPath string
	var gotReq resendEmailRequest

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		if err := json.NewDecoder(r.Body).Decode(&gotReq); err != nil {
			t.Errorf("decode request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":"em_123"}`))
	}))
	t.Cleanup(srv.Close)

	m := newMailer("re_test_key", "irvc <noreply@mail.example.com>")
	m.baseURL = srv.URL

	if err := m.sendRecoveryCode(context.Background(), "ana@example.com", "ana<1>", "ABCDE-FGHIJ", 15*time.Minute); err != nil {
		t.Fatalf("sendRecoveryCode: %v", err)
	}
	if gotAuth != "Bearer re_test_key" {
		t.Fatalf("auth header: want Bearer re_test_key, got %q", gotAuth)
	}
	if gotPath != "/emails" {
		t.Fatalf("path: want /emails, got %q", gotPath)
	}
	if gotReq.From != "irvc <noreply@mail.example.com>" {
		t.Fatalf("from: %q", gotReq.From)
	}
	if len(gotReq.To) != 1 || gotReq.To[0] != "ana@example.com" {
		t.Fatalf("to: %+v", gotReq.To)
	}
	if !strings.Contains(gotReq.Text, "ABCDE-FGHIJ") || !strings.Contains(gotReq.Text, "15 minutes") {
		t.Fatalf("unexpected text body: %q", gotReq.Text)
	}
	if !strings.Contains(gotReq.HTML, "ana&lt;1&gt;") || !strings.Contains(gotReq.HTML, "ABCDE-FGHIJ") {
		t.Fatalf("unexpected html body: %q", gotReq.HTML)
	}

	errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"name":"validation_error","message":"domain not verified"}`))
	}))
	t.Cleanup(errSrv.Close)

	m.baseURL = errSrv.URL
	if _, err := m.sendTestEmail(context.Background(), "delivered@resend.dev"); err == nil || !strings.Contains(err.Error(), "domain not verified") {
		t.Fatalf("expected resend API error message, got %v", err)
	}
}

func TestNormalizeEmail(t *testing.T) {
	got, err := normalizeEmail("  Ana.Test+1@Example.COM ")
	if err != nil || got != "ana.test+1@example.com" {
		t.Fatalf("valid email: got %q err %v", got, err)
	}
	for _, bad := range []string{
		"",
		"not-an-email",
		"Ana <ana@example.com>",
		"ana@localhost",
		"ana@.example.com",
		"ana@example.com.",
		"ana@exa..mple.com",
		"ana test@example.com",
		strings.Repeat("a", 250) + "@example.com",
	} {
		if _, err := normalizeEmail(bad); err == nil {
			t.Fatalf("expected %q to be rejected", bad)
		}
	}
}

func TestRunEmailCommand(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"em_test_ok"}`))
	}))
	t.Cleanup(srv.Close)

	var out bytes.Buffer
	m := newMailer("re_test", "irvc <noreply@mail.example.com>")
	m.baseURL = srv.URL

	if err := runEmailCommandWithMailer(&Config{}, m, []string{"test", "delivered@resend.dev"}, &out); err != nil {
		t.Fatalf("email test command: %v", err)
	}
	if !strings.Contains(out.String(), "sent test email to delivered@resend.dev (id: em_test_ok)") {
		t.Fatalf("unexpected output: %q", out.String())
	}

	if err := runEmailCommand(&Config{}, []string{"test", "delivered@resend.dev"}, &out); err == nil || !strings.Contains(err.Error(), "IRVC_RESEND_API_KEY") {
		t.Fatalf("expected missing key error, got %v", err)
	}
	if err := runEmailCommand(&Config{ResendAPIKey: "re_test"}, []string{"test", "delivered@resend.dev"}, &out); err == nil || !strings.Contains(err.Error(), "IRVC_EMAIL_FROM") {
		t.Fatalf("expected missing from error, got %v", err)
	}
	if err := runEmailCommand(&Config{ResendAPIKey: "re_test", EmailFrom: "noreply@mail.example.com"}, []string{"test", "bad-email"}, &out); err == nil {
		t.Fatal("expected invalid recipient error")
	}
	if err := runEmailCommand(&Config{}, []string{}, &out); err == nil {
		t.Fatal("expected usage error")
	}
	if err := runEmailCommand(&Config{}, []string{"unknown"}, &out); err == nil {
		t.Fatal("expected unknown subcommand error")
	}
}
