// Package proxy implements the HTTP ingress for the UndoLog MCP interceptor.
package proxy

import (
	"log/slog"
	"net/http"

	"undolog-proxy/internal/telemetry"
)

// MountAdminRoutes registers administrative endpoints under /api/v1/admin/
// behind authentication and admin-only role verification.
func MountAdminRoutes(mux *http.ServeMux, mw *MiddlewareStack, admin DeadLetterAdmin, limiter liveLimiter, logger *slog.Logger) {
	adminHandler := NewAdminHandler(admin, limiter, logger)

	adminMux := http.NewServeMux()
	adminMux.HandleFunc("/api/v1/admin/dead-letters", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			reqID := requestIDFrom(r.Context())
			writeError(w, logger, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed", reqID)
			return
		}
		adminHandler.ListDeadLetters(w, r)
	})
	adminMux.HandleFunc("/api/v1/admin/dead-letters/{id}/retry", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			reqID := requestIDFrom(r.Context())
			writeError(w, logger, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed", reqID)
			return
		}
		adminHandler.RetryDeadLetter(w, r)
	})
	adminMux.HandleFunc("/api/v1/admin/dead-letters/{id}/skip", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			reqID := requestIDFrom(r.Context())
			writeError(w, logger, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed", reqID)
			return
		}
		adminHandler.SkipDeadLetter(w, r)
	})
	adminMux.HandleFunc("/api/v1/admin/ratelimits", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			reqID := requestIDFrom(r.Context())
			writeError(w, logger, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed", reqID)
			return
		}
		adminHandler.SetRateLimit(w, r)
	})

	protectedAdmin := mw.PanicRecovery(mw.RequestID(mw.StructuredLogging(mw.Auth(telemetry.Middleware(mw.AdminOnly(adminMux))))))
	mux.Handle("/api/v1/admin/dead-letters", protectedAdmin)
	mux.Handle("/api/v1/admin/dead-letters/", protectedAdmin)
	mux.Handle("/api/v1/admin/ratelimits", protectedAdmin)
}
