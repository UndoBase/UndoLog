package telemetry

import (
	"context"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"testing"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"

	"undolog-proxy/internal/plugin"
)

func setupTestTracer(t *testing.T) (*tracetest.SpanRecorder, *sdktrace.TracerProvider) {
	t.Helper()
	sr := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(sr))
	otel.SetTracerProvider(tp)
	otel.SetTextMapPropagator(propagation.TraceContext{})
	return sr, tp
}

func TestMiddleware_CreatesServerSpanWithAttributes(t *testing.T) {
	sr, tp := setupTestTracer(t)
	defer func() { _ = tp.Shutdown(context.Background()) }()

	handlerCalled := false
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handlerCalled = true
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	})

	mw := Middleware(next)
	req := httptest.NewRequest(http.MethodPost, "/mcp/tool_call", nil)
	req = req.WithContext(plugin.WithOrgID(req.Context(), "org-123"))
	rec := httptest.NewRecorder()

	mw.ServeHTTP(rec, req)

	if !handlerCalled {
		t.Fatal("next handler was not called")
	}

	spans := sr.Ended()
	if len(spans) != 1 {
		t.Fatalf("expected 1 ended span, got %d", len(spans))
	}

	span := spans[0]
	if span.SpanKind() != trace.SpanKindServer {
		t.Fatalf("span kind = %v, want %v", span.SpanKind(), trace.SpanKindServer)
	}
	if span.Name() != "POST /mcp/tool_call" {
		t.Fatalf("span name = %q, want %q", span.Name(), "POST /mcp/tool_call")
	}

	attrs := make(map[string]any)
	for _, a := range span.Attributes() {
		attrs[string(a.Key)] = a.Value.AsInterface()
	}

	if attrs["http.request.method"] != "POST" {
		t.Fatalf("http.request.method = %v, want POST", attrs["http.request.method"])
	}
	if attrs["http.route"] != "/mcp/tool_call" {
		t.Fatalf("http.route = %v, want /mcp/tool_call", attrs["http.route"])
	}
	if attrs["http.response.status_code"] != int64(200) {
		t.Fatalf("http.response.status_code = %v, want 200", attrs["http.response.status_code"])
	}
	if attrs["undolog.org_id"] != "org-123" {
		t.Fatalf("undolog.org_id = %v, want org-123", attrs["undolog.org_id"])
	}
	if span.Status().Code == codes.Error {
		t.Fatalf("expected non-error status for 200 response, got: %v", span.Status())
	}
}

func TestMiddleware_InboundTraceparentSetsParent(t *testing.T) {
	sr, tp := setupTestTracer(t)
	defer func() { _ = tp.Shutdown(context.Background()) }()

	const (
		inboundTraceID = "4bf92f3577b34da6a3ce929d0e0e4736"
		inboundSpanID  = "00f067aa0ba902b7"
	)
	traceparent := "00-" + inboundTraceID + "-" + inboundSpanID + "-01"

	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	mw := Middleware(next)
	req := httptest.NewRequest(http.MethodGet, "/events", nil)
	req.Header.Set("traceparent", traceparent)
	rec := httptest.NewRecorder()

	mw.ServeHTTP(rec, req)

	spans := sr.Ended()
	if len(spans) != 1 {
		t.Fatalf("expected 1 span, got %d", len(spans))
	}

	span := spans[0]
	if span.SpanContext().TraceID().String() != inboundTraceID {
		t.Fatalf("trace ID = %s, want %s", span.SpanContext().TraceID().String(), inboundTraceID)
	}
	if span.Parent().SpanID().String() != inboundSpanID {
		t.Fatalf("parent span ID = %s, want %s", span.Parent().SpanID().String(), inboundSpanID)
	}
}

func TestMiddleware_ResponseContainsMatchingTraceparent(t *testing.T) {
	sr, tp := setupTestTracer(t)
	defer func() { _ = tp.Shutdown(context.Background()) }()

	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	mw := Middleware(next)
	req := httptest.NewRequest(http.MethodPost, "/mcp/tool_call", nil)
	rec := httptest.NewRecorder()

	mw.ServeHTTP(rec, req)

	spans := sr.Ended()
	if len(spans) != 1 {
		t.Fatalf("expected 1 span, got %d", len(spans))
	}

	span := spans[0]
	respHeader := rec.Header().Get("traceparent")
	if respHeader == "" {
		t.Fatal("response missing traceparent header")
	}

	parsed, ok := ParseTraceparent(respHeader)
	if !ok {
		t.Fatalf("response traceparent %q is invalid", respHeader)
	}
	if hex.EncodeToString(parsed.TraceID[:]) != span.SpanContext().TraceID().String() {
		t.Fatalf("response trace ID = %x, want %s", parsed.TraceID, span.SpanContext().TraceID().String())
	}
	if hex.EncodeToString(parsed.SpanID[:]) != span.SpanContext().SpanID().String() {
		t.Fatalf("response span ID = %x, want %s", parsed.SpanID, span.SpanContext().SpanID().String())
	}
}

func TestMiddleware_ForwardedMetadataCarriesMiddlewareSpanID(t *testing.T) {
	sr, tp := setupTestTracer(t)
	defer func() { _ = tp.Shutdown(context.Background()) }()

	var capturedSC SpanContext
	var capturedOK bool

	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedSC, capturedOK = SpanContextFrom(r.Context())
		w.WriteHeader(http.StatusOK)
	})

	mw := Middleware(next)
	req := httptest.NewRequest(http.MethodPost, "/mcp/tool_call", nil)
	rec := httptest.NewRecorder()

	mw.ServeHTTP(rec, req)

	if !capturedOK {
		t.Fatal("expected SpanContext attached to context")
	}

	spans := sr.Ended()
	if len(spans) != 1 {
		t.Fatalf("expected 1 span, got %d", len(spans))
	}

	span := spans[0]
	expectedTraceID := span.SpanContext().TraceID().String()
	expectedSpanID := span.SpanContext().SpanID().String()

	if hex.EncodeToString(capturedSC.TraceID[:]) != expectedTraceID {
		t.Fatalf("captured trace ID = %x, want %s", capturedSC.TraceID, expectedTraceID)
	}
	if hex.EncodeToString(capturedSC.SpanID[:]) != expectedSpanID {
		t.Fatalf("captured span ID = %x, want %s", capturedSC.SpanID, expectedSpanID)
	}

	tpHeader, _ := PropagateMetadata(capturedSC)
	parsedTP, ok := ParseTraceparent(tpHeader)
	if !ok {
		t.Fatalf("PropagateMetadata produced invalid traceparent: %s", tpHeader)
	}
	if hex.EncodeToString(parsedTP.SpanID[:]) != expectedSpanID {
		t.Fatalf("propagated span ID = %x, want %s", parsedTP.SpanID, expectedSpanID)
	}
}

func TestMiddleware_5xxRecordsErrorStatus(t *testing.T) {
	sr, tp := setupTestTracer(t)
	defer func() { _ = tp.Shutdown(context.Background()) }()

	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	})

	mw := Middleware(next)
	req := httptest.NewRequest(http.MethodPost, "/mcp/tool_call", nil)
	rec := httptest.NewRecorder()

	mw.ServeHTTP(rec, req)

	spans := sr.Ended()
	if len(spans) != 1 {
		t.Fatalf("expected 1 span, got %d", len(spans))
	}

	span := spans[0]
	if span.Status().Code != codes.Error {
		t.Fatalf("status code = %v, want %v", span.Status().Code, codes.Error)
	}
	if span.Status().Description != "Bad Gateway" {
		t.Fatalf("status description = %q, want %q", span.Status().Description, "Bad Gateway")
	}

	attrs := make(map[string]any)
	for _, a := range span.Attributes() {
		attrs[string(a.Key)] = a.Value.AsInterface()
	}
	if attrs["http.response.status_code"] != int64(502) {
		t.Fatalf("http.response.status_code = %v, want 502", attrs["http.response.status_code"])
	}
}

func TestMiddleware_RouteNormalization(t *testing.T) {
	sr, tp := setupTestTracer(t)
	defer func() { _ = tp.Shutdown(context.Background()) }()

	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	mw := Middleware(next)

	testCases := []struct {
		path      string
		wantRoute string
	}{
		{"/approvals/abc-123/approve", "/approvals/{id}/approve"},
		{"/approvals/abc-123/reject", "/approvals/{id}/reject"},
		{"/approvals/abc-123", "/approvals/{id}"},
		{"/api/v1/admin/dead-letters/dlq-99/retry", "/api/v1/admin/dead-letters/{id}/retry"},
		{"/api/v1/admin/dead-letters/dlq-99/skip", "/api/v1/admin/dead-letters/{id}/skip"},
		{"/api/v1/admin/ratelimits", "/api/v1/admin/ratelimits"},
	}

	for _, tc := range testCases {
		req := httptest.NewRequest(http.MethodPost, tc.path, nil)
		rec := httptest.NewRecorder()
		mw.ServeHTTP(rec, req)
	}

	spans := sr.Ended()
	if len(spans) != len(testCases) {
		t.Fatalf("expected %d spans, got %d", len(testCases), len(spans))
	}

	for i, tc := range testCases {
		span := spans[i]
		wantName := "POST " + tc.wantRoute
		if span.Name() != wantName {
			t.Errorf("case %s: name = %q, want %q", tc.path, span.Name(), wantName)
		}
		var gotRoute string
		for _, a := range span.Attributes() {
			if a.Key == "http.route" {
				gotRoute = a.Value.AsString()
			}
		}
		if gotRoute != tc.wantRoute {
			t.Errorf("case %s: http.route = %q, want %q", tc.path, gotRoute, tc.wantRoute)
		}
	}
}
