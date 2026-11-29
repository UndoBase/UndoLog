// Package proxy tests the administrative rate limit policy endpoints.
package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"undolog-proxy/internal/protocol"
)

func newTestServerWithLimiter(t *testing.T, memberKeys, adminKeys map[string]string, rps float64, burst int, logBuf *bytes.Buffer) *Server {
	t.Helper()
	cfg := Config{
		ListenAddr:         ":0",
		TrustedAPIKeys:     memberKeys,
		AdminAPIKeys:       adminKeys,
		RequestTimeout:     5 * time.Second,
		RateLimitRPS:       rps,
		RateLimitBurst:     burst,
		LogLevel:           "info",
		EngineRetryBackoff: 10 * time.Millisecond,
	}
	var handler slog.Handler
	if logBuf != nil {
		handler = slog.NewTextHandler(logBuf, &slog.HandlerOptions{Level: slog.LevelInfo})
	} else {
		handler = slog.NewTextHandler(&bytes.Buffer{}, &slog.HandlerOptions{Level: slog.LevelInfo})
	}
	logger := slog.New(handler)
	srv, err := NewServer(cfg, &mockDLQEngine{}, &mockExecutor{}, nil, logger)
	if err != nil {
		t.Fatalf("NewServer failed: %v", err)
	}
	return srv
}

func TestAdminRateLimits_AdminKeySetsOwnOrg(t *testing.T) {
	var logBuf bytes.Buffer
	srv := newTestServerWithLimiter(t,
		map[string]string{"member-key": "org-1"},
		map[string]string{"admin-key": "org-1"},
		10, 10, &logBuf,
	)

	body := `{"org_id":"org-1","rps":25.5,"burst":50}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/ratelimits", bytes.NewBufferString(body))
	req.Header.Set("X-Api-Key", "admin-key")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	srv.handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200, body: %s", rec.Code, rec.Body.String())
	}

	var resp setRateLimitResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}
	if resp.OrgID != "org-1" || resp.RPS != 25.5 || resp.Burst != 50 || !resp.Override {
		t.Fatalf("unexpected response: %+v", resp)
	}

	logs := logBuf.String()
	if !strings.Contains(logs, "admin rate limit modified") || !strings.Contains(logs, "org_id=org-1") {
		t.Fatalf("expected audit log, got:\n%s", logs)
	}
}

func TestAdminRateLimits_MemberKeyReceives403(t *testing.T) {
	srv := newTestServerWithLimiter(t,
		map[string]string{"member-key": "org-1"},
		map[string]string{"admin-key": "org-1"},
		10, 10, nil,
	)

	body := `{"org_id":"org-1","rps":25,"burst":50}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/ratelimits", bytes.NewBufferString(body))
	req.Header.Set("X-Api-Key", "member-key")
	rec := httptest.NewRecorder()

	srv.handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "admin access required") {
		t.Fatalf("expected admin access required error, got: %s", rec.Body.String())
	}
}

func TestAdminRateLimits_CrossOrgReceives403(t *testing.T) {
	srv := newTestServerWithLimiter(t,
		map[string]string{"member-key": "org-1"},
		map[string]string{"admin-key": "org-1"},
		10, 10, nil,
	)

	// Admin of org-1 attempts to modify org-2.
	body := `{"org_id":"org-2","rps":25,"burst":50}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/ratelimits", bytes.NewBufferString(body))
	req.Header.Set("X-Api-Key", "admin-key")
	rec := httptest.NewRecorder()

	srv.handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "admin key cannot modify rate limits for another organization") {
		t.Fatalf("expected cross-org error, got: %s", rec.Body.String())
	}
}

func TestAdminRateLimits_InvalidAndNaNReturn400(t *testing.T) {
	srv := newTestServerWithLimiter(t,
		nil,
		map[string]string{"admin-key": "org-1"},
		10, 10, nil,
	)

	badBodies := []string{
		`not json`,
		`{"org_id":"","rps":10,"burst":10}`,
		`{"org_id":"org-1","burst":10}`,
		`{"org_id":"org-1","rps":10}`,
		`{"org_id":"org-1","rps":-5,"burst":10}`,
		`{"org_id":"org-1","rps":10,"burst":-1}`,
		`{"org_id":"org-1","rps":10,"burst":0}`,
		`{"org_id":"org-1","rps":0,"burst":10}`,
	}

	for _, b := range badBodies {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/ratelimits", bytes.NewBufferString(b))
		req.Header.Set("X-Api-Key", "admin-key")
		rec := httptest.NewRecorder()

		srv.handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Errorf("body %q status = %d, want 400", b, rec.Code)
		}
	}
}

func TestAdminRateLimits_UnmountedLimiterReturns503(t *testing.T) {
	// Server started with RateLimitRPS = 0 (limiter unmounted).
	srv := newTestServerWithLimiter(t,
		nil,
		map[string]string{"admin-key": "org-1"},
		0, 0, nil,
	)

	body := `{"org_id":"org-1","rps":25,"burst":50}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/ratelimits", bytes.NewBufferString(body))
	req.Header.Set("X-Api-Key", "admin-key")
	rec := httptest.NewRecorder()

	srv.handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503 when limiter unmounted", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "rate limiter is not enabled") {
		t.Fatalf("unexpected error: %s", rec.Body.String())
	}
}

func TestAdminRateLimits_ZeroZeroRemovesOverride(t *testing.T) {
	srv := newTestServerWithLimiter(t,
		nil,
		map[string]string{"admin-key": "org-1"},
		10, 10, nil,
	)

	body := `{"org_id":"org-1","rps":0,"burst":0}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/ratelimits", bytes.NewBufferString(body))
	req.Header.Set("X-Api-Key", "admin-key")
	rec := httptest.NewRecorder()

	srv.handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}

	var resp setRateLimitResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if resp.Override != false || resp.RPS != 0 || resp.Burst != 0 {
		t.Fatalf("expected override=false for 0/0, got %+v", resp)
	}
}

func TestAdminRateLimits_MethodNotAllowed(t *testing.T) {
	srv := newTestServerWithLimiter(t,
		nil,
		map[string]string{"admin-key": "org-1"},
		10, 10, nil,
	)

	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		req := httptest.NewRequest(method, "/api/v1/admin/ratelimits", nil)
		req.Header.Set("X-Api-Key", "admin-key")
		rec := httptest.NewRecorder()

		srv.handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusMethodNotAllowed {
			t.Errorf("method %s status = %d, want 405", method, rec.Code)
		}
	}
}

func TestAdminRateLimits_UnauthenticatedReturns401(t *testing.T) {
	srv := newTestServerWithLimiter(t,
		nil,
		map[string]string{"admin-key": "org-1"},
		10, 10, nil,
	)

	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/ratelimits", bytes.NewBufferString(`{"org_id":"org-1","rps":25,"burst":50}`))
	rec := httptest.NewRecorder()

	srv.handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401 without API key", rec.Code)
	}
}

type mockExecutor struct{}

func (m *mockExecutor) Execute(ctx context.Context, call protocol.ToolCall) (protocol.ToolResult, error) {
	return protocol.ToolResult{Success: true}, nil
}
