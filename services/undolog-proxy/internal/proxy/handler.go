// Package proxy implements the HTTP ingress for the UndoLog MCP interceptor.
//
// It owns tool-call interception, canonical signature generation, upstream tool
// execution, and the commit/fail/approval routing that mirrors the Rust engine.
package proxy

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	grpcstatus "google.golang.org/grpc/status"

	"undolog-proxy/internal/approval"
	"undolog-proxy/internal/engine"
	"undolog-proxy/internal/metrics"
	"undolog-proxy/internal/protocol"
	"undolog-proxy/internal/sse"
	"undolog-proxy/internal/telemetry"
)

// ErrToolExecutorNotConfigured is returned when no upstream tool executor exists.
var ErrToolExecutorNotConfigured = errors.New("tool executor not configured")

// ToolExecutor executes a proxied tool call against the upstream MCP tool server.
type ToolExecutor interface {
	Execute(ctx context.Context, call protocol.ToolCall) (protocol.ToolResult, error)
}

// ToolExecutorFunc adapts a function into a ToolExecutor.
type ToolExecutorFunc func(ctx context.Context, call protocol.ToolCall) (protocol.ToolResult, error)

// Execute invokes the wrapped function.
func (f ToolExecutorFunc) Execute(ctx context.Context, call protocol.ToolCall) (protocol.ToolResult, error) {
	return f(ctx, call)
}

// HTTPToolExecutor forwards tool calls to an upstream HTTP endpoint.
type HTTPToolExecutor struct {
	baseURL string
	client  *http.Client
	metrics *metrics.Registry
}

// NewHTTPToolExecutor constructs an HTTP-based tool executor for the given
// endpoint. The client timeout mirrors the configured request timeout so a
// lower RequestTimeout setting shortens upstream waits instead of always
// waiting the hardcoded 30 seconds.
func NewHTTPToolExecutor(baseURL string, timeout time.Duration) (*HTTPToolExecutor, error) {
	if baseURL == "" {
		return nil, ErrToolExecutorNotConfigured
	}
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	return &HTTPToolExecutor{
		baseURL: baseURL,
		client:  &http.Client{Timeout: timeout},
	}, nil
}

// SetMetrics wires the registry so upstream execution latency and failures are
// exposed on /metrics. A nil registry disables instrumentation.
func (e *HTTPToolExecutor) SetMetrics(reg *metrics.Registry) {
	e.metrics = reg
}

// Execute posts the tool call to the upstream endpoint and decodes the result.
//
// A 4xx or 5xx upstream response is decoded as a ToolResult when the body
// looks like one, so a logical tool failure (for example the mock tool server's
// 404 with a {"success": false, "error": "customer not found"} body) flows
// through as a result instead of surfacing as a transport error and triggering
// Fail. Bodies that are not a ToolResult, including an empty body, still
// surface as a transport error.
func (e *HTTPToolExecutor) Execute(ctx context.Context, call protocol.ToolCall) (result protocol.ToolResult, err error) {
	start := time.Now()
	defer func() { e.observe(start, err) }()
	if e == nil {
		return protocol.ToolResult{}, ErrToolExecutorNotConfigured
	}
	body, err := json.Marshal(call)
	if err != nil {
		return protocol.ToolResult{}, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.baseURL, bytes.NewReader(body))
	if err != nil {
		return protocol.ToolResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := e.client.Do(req)
	if err != nil {
		return protocol.ToolResult{}, err
	}
	defer resp.Body.Close()

	payload, err := io.ReadAll(resp.Body)
	if err != nil {
		return protocol.ToolResult{}, err
	}
	if resp.StatusCode >= 400 {
		if isToolResultBody(payload) {
			var result protocol.ToolResult
			if err := json.Unmarshal(payload, &result); err == nil {
				return result, nil
			}
		}
		if len(payload) == 0 {
			return protocol.ToolResult{}, errors.New(resp.Status)
		}
		return protocol.ToolResult{}, errors.New(string(payload))
	}

	if len(payload) > 0 {
		if err := json.Unmarshal(payload, &result); err != nil {
			return protocol.ToolResult{}, err
		}
	}
	return result, nil
}

// Metric names exposed by the tool executor.
const (
	executorDurationMetric = "undolog_proxy_executor_duration_seconds"
)

// observe publishes upstream execution duration to the shared registry. The
// result label distinguishes outcome from transport error.
func (e *HTTPToolExecutor) observe(start time.Time, err error) {
	if e == nil || e.metrics == nil {
		return
	}
	result := "success"
	if err != nil {
		result = "error"
	}
	e.metrics.Histogram(executorDurationMetric, "Upstream tool executor duration in seconds", nil, "result").
		Observe(time.Since(start).Seconds(), result)
}

// isToolResultBody reports whether a non-2xx upstream payload looks like a
// serialized protocol.ToolResult rather than an arbitrary error document. The
// ToolResult JSON contract always carries at least one of the success, output,
// or error keys, so their presence distinguishes a structured tool result from
// a proxy error page or a plain-text status line.
func isToolResultBody(payload []byte) bool {
	if len(payload) == 0 {
		return false
	}
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(payload, &keys); err != nil {
		return false
	}
	for _, key := range []string{"success", "output", "error"} {
		if _, ok := keys[key]; ok {
			return true
		}
	}
	return false
}

// Handler intercepts tool calls, routes them through the engine, and emits SSE events.
type Handler struct {
	engineClient   protocol.EngineClient
	executor       ToolExecutor
	approvals      *approval.Store
	broadcaster    *sse.Broadcaster
	requestTimeout time.Duration
	maxBodyBytes   int64
	logger         *slog.Logger
}

// NewHandler wires the engine client, executor, approval store, and broadcaster together.
func NewHandler(engineClient protocol.EngineClient, executor ToolExecutor, approvals *approval.Store, broadcaster *sse.Broadcaster, requestTimeout time.Duration, maxBodyBytes int64, logger *slog.Logger) *Handler {
	if logger == nil {
		logger = slog.Default()
	}
	if maxBodyBytes <= 0 {
		maxBodyBytes = 1 << 20
	}
	return &Handler{
		engineClient:   engineClient,
		executor:       executor,
		approvals:      approvals,
		broadcaster:    broadcaster,
		requestTimeout: requestTimeout,
		maxBodyBytes:   maxBodyBytes,
		logger:         logger,
	}
}

type toolCallRequest struct {
	SessionID   string          `json:"session_id"`
	ToolName    string          `json:"tool_name"`
	ToolVersion string          `json:"tool_version,omitempty"`
	StepIndex   uint32          `json:"step_index,omitempty"`
	Args        json.RawMessage `json:"args"`
}

// ServeHTTP processes POST /mcp/tool_call requests through the interception flow.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, h.logger, http.StatusMethodNotAllowed, "method_not_allowed", "POST required", requestIDFrom(r.Context()))
		return
	}

	orgID := orgIDFrom(r.Context())
	if orgID == "" {
		writeError(w, h.logger, http.StatusUnauthorized, "auth_failed", "org id missing from request context", requestIDFrom(r.Context()))
		return
	}

	var req toolCallRequest
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, h.maxBodyBytes)).Decode(&req)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeError(w, h.logger, http.StatusRequestEntityTooLarge, "body_too_large", "request body exceeds the configured limit", requestIDFrom(r.Context()))
		} else {
			writeError(w, h.logger, http.StatusBadRequest, "invalid_request", "invalid JSON body", requestIDFrom(r.Context()))
		}
		return
	}
	if req.SessionID == "" || req.ToolName == "" {
		writeError(w, h.logger, http.StatusBadRequest, "invalid_request", "session_id and tool_name are required", requestIDFrom(r.Context()))
		return
	}

	signature, err := CanonicalSignature(req.ToolName, req.Args)
	if err != nil {
		writeError(w, h.logger, http.StatusBadRequest, "invalid_request", "unable to canonicalize tool args", requestIDFrom(r.Context()))
		return
	}

	call := protocol.ToolCall{
		OrgID:       orgID,
		SessionID:   req.SessionID,
		ToolName:    req.ToolName,
		ToolVersion: req.ToolVersion,
		StepIndex:   req.StepIndex,
		Args:        req.Args,
		Signature:   signature,
	}

	ctx := engine.WithRequestID(r.Context(), requestIDFrom(r.Context()))

	// Extract and propagate W3C trace context for distributed tracing.
	sc, ok := telemetry.SpanContextFrom(r.Context())
	if !ok {
		sc = telemetry.ExtractFromRequest(r)
		ctx = telemetry.WithSpanContext(ctx, sc)
	}

	if h.requestTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, h.requestTimeout)
		defer cancel()
	}

	h.logger.Info("intercept request",
		"session_id", req.SessionID,
		"tool_name", req.ToolName,
		"step_index", req.StepIndex,
		"trace_id", hexTraceID(sc.TraceID),
	)

	outcome, err := h.engineClient.Intercept(ctx, protocol.InterceptRequest{ToolCall: call})
	if err != nil {
		h.logger.Error("intercept failed", "request_id", requestIDFrom(r.Context()), "error", err)
		h.emit(sse.Event{
			Type:      sse.EventEffectFailed,
			OrgID:     orgID,
			SessionID: req.SessionID,
			Payload:   json.RawMessage(`{"stage":"intercept","error":"failed"}`),
		})
		httpStatus := http.StatusBadGateway
		if engine.IsOverload(err) {
			// Server capacity, not engine failure: mark the answer
			// retryable so SDKs back off instead of reporting a broken
			// proxy. The envelope code still names the failed stage.
			w.Header().Set("Retry-After", protocol.BusyRetryAfter)
			httpStatus = http.StatusServiceUnavailable
		}
		writeError(w, h.logger, httpStatus, "intercept_failed", err.Error(), requestIDFrom(r.Context()))
		return
	}

	h.emit(sse.Event{
		Type:      sse.EventEffectIntercepted,
		OrgID:     orgID,
		SessionID: req.SessionID,
		Payload:   json.RawMessage(`{"stage":"intercepted"}`),
	})

	// Route the engine decision into the appropriate execution path.
	switch outcome.Outcome {
	case protocol.InterceptExecute:
		result, execErr := h.executor.Execute(ctx, call)
		if execErr != nil {
			if failErr := h.engineClient.Fail(ctx, protocol.FailRequest{
				OrgID:     orgID,
				SessionID: req.SessionID,
				EffectID:  outcome.EffectID,
				Error:     execErr.Error(),
			}); failErr != nil {
				h.logger.Error("commit failed after execution failure", "effect_id", outcome.EffectID, "exec_error", execErr, "fail_error", failErr)
			}
			h.emit(sse.Event{
				Type:      sse.EventEffectFailed,
				OrgID:     orgID,
				SessionID: req.SessionID,
				EffectID:  outcome.EffectID,
				Payload:   json.RawMessage(`{"stage":"execute","error":"failed"}`),
			})
			writeError(w, h.logger, http.StatusBadGateway, "tool_error", execErr.Error(), requestIDFrom(r.Context()))
			return
		}
		if err := h.engineClient.Commit(ctx, protocol.CommitRequest{
			OrgID:     orgID,
			SessionID: req.SessionID,
			EffectID:  outcome.EffectID,
			Result:    result,
		}); err != nil {
			h.emit(sse.Event{
				Type:      sse.EventEffectFailed,
				OrgID:     orgID,
				SessionID: req.SessionID,
				EffectID:  outcome.EffectID,
				Payload:   json.RawMessage(`{"stage":"commit","error":"failed"}`),
			})
			httpStatus := http.StatusBadGateway
			if engine.IsOverload(err) {
				// Server capacity, not engine failure: answer retryable.
				w.Header().Set("Retry-After", protocol.BusyRetryAfter)
				httpStatus = http.StatusServiceUnavailable
			}
			writeError(w, h.logger, httpStatus, "commit_failed", err.Error(), requestIDFrom(r.Context()))
			return
		}
		h.emit(sse.Event{
			Type:      sse.EventEffectCommitted,
			OrgID:     orgID,
			SessionID: req.SessionID,
			EffectID:  outcome.EffectID,
			Payload:   json.RawMessage(`{"stage":"committed"}`),
		})
		writeJSON(w, h.logger, http.StatusOK, map[string]any{
			"status":    "executed",
			"effect_id": outcome.EffectID,
			"result":    result,
		})
	case protocol.InterceptReplay:
		h.emit(sse.Event{
			Type:      sse.EventEffectReplayed,
			OrgID:     orgID,
			SessionID: req.SessionID,
			EffectID:  outcome.EffectID,
			Payload:   json.RawMessage(`{"stage":"replayed"}`),
		})
		writeJSON(w, h.logger, http.StatusOK, map[string]any{
			"status":    "replayed",
			"effect_id": outcome.EffectID,
			"result":    outcome.CachedResult,
		})
	case protocol.InterceptAwaitingApproval:
		approvalID := outcome.ApprovalID
		if h.approvals != nil {
			rec := h.approvals.Create(approval.Record{
				ID:        approvalID,
				OrgID:     orgID,
				SessionID: req.SessionID,
				EffectID:  outcome.EffectID,
				ToolName:  req.ToolName,
				Args:      append([]byte(nil), req.Args...),
				Status:    approval.StatusPending,
			})
			approvalID = rec.ID
		}
		h.emit(sse.Event{
			Type:       sse.EventApprovalRequired,
			OrgID:      orgID,
			SessionID:  req.SessionID,
			EffectID:   outcome.EffectID,
			ApprovalID: approvalID,
			Payload:    json.RawMessage(`{"stage":"approval_required"}`),
		})
		writeJSON(w, h.logger, http.StatusAccepted, map[string]any{
			"status":      "pending_approval",
			"approval_id": approvalID,
			"retry_after": 5,
		})
	default:
		writeError(w, h.logger, http.StatusInternalServerError, "intercept_failed", "unexpected intercept outcome", requestIDFrom(r.Context()))
	}
}

func (h *Handler) emit(evt sse.Event) {
	if h.broadcaster != nil {
		h.broadcaster.Emit(evt)
	}
}

// hexTraceID formats a 16-byte trace ID as a hex string for structured logging.
func hexTraceID(id [16]byte) string {
	return hex.EncodeToString(id[:])
}

// isValidUUID reports whether s is a standard 36-character hyphenated UUID.
func isValidUUID(s string) bool {
	if len(s) != 36 {
		return false
	}
	if s[8] != '-' || s[13] != '-' || s[18] != '-' || s[23] != '-' {
		return false
	}
	var b [16]byte
	cleaned := s[0:8] + s[9:13] + s[14:18] + s[19:23] + s[24:36]
	_, err := hex.Decode(b[:], []byte(cleaned))
	return err == nil
}

// DeadLetterAdmin defines administrative operations for dead-letter records.
type DeadLetterAdmin interface {
	ListDeadLetters(ctx context.Context, req protocol.ListDeadLettersRequest) (protocol.ListDeadLettersResponse, error)
	RetryDeadLetter(ctx context.Context, req protocol.RetryDeadLetterRequest) (protocol.RetryDeadLetterResponse, error)
	SkipDeadLetter(ctx context.Context, req protocol.SkipDeadLetterRequest) (protocol.SkipDeadLetterResponse, error)
}

// AdminHandler serves administrative HTTP routes.
type AdminHandler struct {
	admin       DeadLetterAdmin
	rateLimiter liveLimiter
	logger      *slog.Logger
}

// NewAdminHandler constructs an administrative handler.
func NewAdminHandler(admin DeadLetterAdmin, limiter liveLimiter, logger *slog.Logger) *AdminHandler {
	if logger == nil {
		logger = slog.Default()
	}
	return &AdminHandler{
		admin:       admin,
		rateLimiter: limiter,
		logger:      logger,
	}
}

// ListDeadLetters handles GET /api/v1/admin/dead-letters?state=failed.
func (h *AdminHandler) ListDeadLetters(w http.ResponseWriter, r *http.Request) {
	reqID := requestIDFrom(r.Context())
	if h.admin == nil {
		writeError(w, h.logger, http.StatusNotImplemented, "dead_letter_unavailable", "dead-letter queue is not supported on this engine backend", reqID)
		return
	}
	orgID := orgIDFrom(r.Context())
	if orgID == "" {
		writeError(w, h.logger, http.StatusUnauthorized, "auth_failed", "unauthenticated", reqID)
		return
	}

	stateParam := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("state")))
	if stateParam == "" {
		stateParam = "failed"
	}
	switch stateParam {
	case "failed", "retrying", "skipped":
	default:
		writeError(w, h.logger, http.StatusBadRequest, "invalid_argument", "state must be one of: failed, retrying, skipped", reqID)
		return
	}

	resp, err := h.admin.ListDeadLetters(r.Context(), protocol.ListDeadLettersRequest{
		OrgID: orgID,
		State: stateParam,
	})
	if err != nil {
		h.writeEngineError(w, err, reqID)
		return
	}

	h.logger.Info("admin dead letters listed",
		"org_id", orgID,
		"entry_count", resp.Count,
		"state", stateParam,
		"request_id", reqID,
	)

	writeJSON(w, h.logger, http.StatusOK, resp)
}

// RetryDeadLetter handles POST /api/v1/admin/dead-letters/{id}/retry.
func (h *AdminHandler) RetryDeadLetter(w http.ResponseWriter, r *http.Request) {
	reqID := requestIDFrom(r.Context())
	if r.Method != http.MethodPost {
		writeError(w, h.logger, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed", reqID)
		return
	}
	if h.admin == nil {
		writeError(w, h.logger, http.StatusNotImplemented, "dead_letter_unavailable", "dead-letter queue is not supported on this engine backend", reqID)
		return
	}
	orgID := orgIDFrom(r.Context())
	if orgID == "" {
		writeError(w, h.logger, http.StatusUnauthorized, "auth_failed", "unauthenticated", reqID)
		return
	}

	id := r.PathValue("id")
	if !isValidUUID(id) {
		writeError(w, h.logger, http.StatusBadRequest, "invalid_argument", "invalid dead-letter id: must be a valid UUID", reqID)
		return
	}

	resp, err := h.admin.RetryDeadLetter(r.Context(), protocol.RetryDeadLetterRequest{
		OrgID:        orgID,
		DeadLetterID: id,
	})
	if err != nil {
		h.writeEngineError(w, err, reqID)
		return
	}

	h.logger.Info("admin dead letter action",
		"org_id", orgID,
		"action", "retry",
		"dead_letter_id", id,
		"request_id", reqID,
		"outcome", resp.Record.State,
	)

	writeJSON(w, h.logger, http.StatusOK, resp.Record)
}

// SkipDeadLetter handles POST /api/v1/admin/dead-letters/{id}/skip.
func (h *AdminHandler) SkipDeadLetter(w http.ResponseWriter, r *http.Request) {
	reqID := requestIDFrom(r.Context())
	if r.Method != http.MethodPost {
		writeError(w, h.logger, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed", reqID)
		return
	}
	if h.admin == nil {
		writeError(w, h.logger, http.StatusNotImplemented, "dead_letter_unavailable", "dead-letter queue is not supported on this engine backend", reqID)
		return
	}
	orgID := orgIDFrom(r.Context())
	if orgID == "" {
		writeError(w, h.logger, http.StatusUnauthorized, "auth_failed", "unauthenticated", reqID)
		return
	}

	id := r.PathValue("id")
	if !isValidUUID(id) {
		writeError(w, h.logger, http.StatusBadRequest, "invalid_argument", "invalid dead-letter id: must be a valid UUID", reqID)
		return
	}

	resp, err := h.admin.SkipDeadLetter(r.Context(), protocol.SkipDeadLetterRequest{
		OrgID:        orgID,
		DeadLetterID: id,
	})
	if err != nil {
		h.writeEngineError(w, err, reqID)
		return
	}

	h.logger.Info("admin dead letter action",
		"org_id", orgID,
		"action", "skip",
		"dead_letter_id", id,
		"request_id", reqID,
		"outcome", resp.Record.State,
	)

	writeJSON(w, h.logger, http.StatusOK, resp.Record)
}

func (h *AdminHandler) writeEngineError(w http.ResponseWriter, err error, reqID string) {
	if grpcstatus.Code(err) == codes.NotFound {
		writeError(w, h.logger, http.StatusNotFound, "dead_letter_not_found", "dead-letter record not found", reqID)
		return
	}
	if grpcstatus.Code(err) == codes.Unimplemented {
		writeError(w, h.logger, http.StatusNotImplemented, "dead_letter_unavailable", "dead-letter queue is not supported on this engine backend", reqID)
		return
	}
	if engine.IsOverload(err) || grpcstatus.Code(err) == codes.Unavailable {
		w.Header().Set("Retry-After", protocol.BusyRetryAfter)
		writeError(w, h.logger, http.StatusServiceUnavailable, "engine_unavailable", "engine unavailable or overloaded", reqID)
		return
	}
	writeError(w, h.logger, http.StatusBadGateway, "engine_error", "engine RPC failed: "+err.Error(), reqID)
}

type setRateLimitRequest struct {
	OrgID string   `json:"org_id"`
	RPS   *float64 `json:"rps"`
	Burst *int     `json:"burst"`
}

type setRateLimitResponse struct {
	OrgID    string  `json:"org_id"`
	RPS      float64 `json:"rps"`
	Burst    int     `json:"burst"`
	Override bool    `json:"override"`
}

// SetRateLimit handles POST /api/v1/admin/ratelimits.
func (h *AdminHandler) SetRateLimit(w http.ResponseWriter, r *http.Request) {
	reqID := requestIDFrom(r.Context())
	if r.Method != http.MethodPost {
		writeError(w, h.logger, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed", reqID)
		return
	}
	callerOrg := orgIDFrom(r.Context())
	if callerOrg == "" {
		writeError(w, h.logger, http.StatusUnauthorized, "auth_failed", "unauthenticated", reqID)
		return
	}
	if h.rateLimiter == nil {
		writeError(w, h.logger, http.StatusServiceUnavailable, "service_unavailable", "rate limiter is not enabled", reqID)
		return
	}

	var req setRateLimitRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, h.logger, http.StatusBadRequest, "invalid_argument", "malformed request body", reqID)
		return
	}
	if req.OrgID == "" || req.RPS == nil || req.Burst == nil {
		writeError(w, h.logger, http.StatusBadRequest, "invalid_argument", "org_id, rps, and burst are required", reqID)
		return
	}

	if req.OrgID != callerOrg {
		writeError(w, h.logger, http.StatusForbidden, "auth_failed", "admin key cannot modify rate limits for another organization", reqID)
		return
	}

	rps := *req.RPS
	burst := *req.Burst
	if math.IsNaN(rps) || math.IsInf(rps, 0) || rps < 0 || burst < 0 {
		writeError(w, h.logger, http.StatusBadRequest, "invalid_argument", "rps and burst must not be negative, NaN, or infinite", reqID)
		return
	}
	if (rps == 0 && burst > 0) || (rps > 0 && burst == 0) {
		writeError(w, h.logger, http.StatusBadRequest, "invalid_argument", "rps and burst must both be positive or both zero", reqID)
		return
	}

	if err := h.rateLimiter.SetOrgLimit(req.OrgID, rps, burst); err != nil {
		writeError(w, h.logger, http.StatusBadRequest, "invalid_argument", err.Error(), reqID)
		return
	}

	role := string(RoleFrom(r.Context()))
	h.logger.Info("admin rate limit modified",
		"org_id", req.OrgID,
		"rps", rps,
		"burst", burst,
		"request_id", reqID,
		"role", role,
	)

	resp := setRateLimitResponse{
		OrgID:    req.OrgID,
		RPS:      rps,
		Burst:    burst,
		Override: rps > 0 && burst > 0,
	}
	writeJSON(w, h.logger, http.StatusOK, resp)
}
