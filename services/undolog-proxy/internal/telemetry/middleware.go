// Package telemetry provides distributed tracing support for the UndoLog proxy.
package telemetry

import (
	"net/http"
	"strings"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
	"go.opentelemetry.io/otel/trace"

	"undolog-proxy/internal/plugin"
)

// tracerName is the instrumentation library name for proxy server spans.
const tracerName = "undolog-proxy"

// SpanContextFromOTel converts an OpenTelemetry trace.SpanContext to internal SpanContext.
func SpanContextFromOTel(sc trace.SpanContext) SpanContext {
	return SpanContext{
		TraceID: sc.TraceID(),
		SpanID:  sc.SpanID(),
		Flags:   byte(sc.TraceFlags()),
		State:   sc.TraceState().String(),
	}
}

// normalizedRoute collapses high-cardinality path parameters into route patterns.
func normalizedRoute(path string) string {
	const approvalsPrefix = "/approvals/"
	if strings.HasPrefix(path, approvalsPrefix) {
		rest := path[len(approvalsPrefix):]
		if idx := strings.IndexByte(rest, '/'); idx >= 0 {
			suffix := strings.TrimRight(rest[idx:], "/")
			if suffix == "/approve" || suffix == "/reject" {
				return approvalsPrefix + "{id}" + suffix
			}
		}
		if !strings.Contains(rest, "/") {
			return approvalsPrefix + "{id}"
		}
	}

	const deadLettersPrefix = "/api/v1/admin/dead-letters/"
	if strings.HasPrefix(path, deadLettersPrefix) {
		rest := path[len(deadLettersPrefix):]
		if idx := strings.IndexByte(rest, '/'); idx >= 0 {
			suffix := strings.TrimRight(rest[idx:], "/")
			if suffix == "/retry" || suffix == "/skip" {
				return deadLettersPrefix + "{id}" + suffix
			}
		}
	}

	return path
}

// statusResponseWriter records the HTTP response status code while delegating
// writes to the underlying http.ResponseWriter.
type statusResponseWriter struct {
	http.ResponseWriter
	statusCode int
}

func (rw *statusResponseWriter) WriteHeader(code int) {
	rw.statusCode = code
	rw.ResponseWriter.WriteHeader(code)
}

func (rw *statusResponseWriter) Flush() {
	if f, ok := rw.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Unwrap exposes the underlying writer so http.ResponseController can reach
// flusher, hijacker, or deadline controls on the server's response.
func (rw *statusResponseWriter) Unwrap() http.ResponseWriter {
	return rw.ResponseWriter
}

// Middleware returns an HTTP middleware that extracts incoming W3C trace context,
// starts an OpenTelemetry server span for each protected request, records semantic
// attributes, and attaches the active span context for downstream gRPC forwarding.
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		propagator := otel.GetTextMapPropagator()
		ctx := propagator.Extract(r.Context(), propagation.HeaderCarrier(r.Header))

		tracer := otel.GetTracerProvider().Tracer(tracerName)
		route := normalizedRoute(r.URL.Path)
		spanName := r.Method + " " + route

		ctx, span := tracer.Start(ctx, spanName, trace.WithSpanKind(trace.SpanKindServer))
		defer span.End()

		span.SetAttributes(
			semconv.HTTPRequestMethodKey.String(r.Method),
			semconv.HTTPRoute(route),
		)

		orgID := plugin.OrgIDFrom(ctx)
		if orgID == "" {
			orgID = r.Header.Get("X-Org-Id")
		}
		if orgID != "" {
			span.SetAttributes(
				attribute.String("undolog.org_id", orgID),
				attribute.String("org_id", orgID),
			)
		}

		spanCtx := span.SpanContext()
		var sc SpanContext
		if spanCtx.IsValid() {
			sc = SpanContextFromOTel(spanCtx)
		} else {
			sc = ExtractFromRequest(r)
		}
		ctx = WithSpanContext(ctx, sc)

		InjectResponseHeaders(w, sc)
		propagator.Inject(ctx, propagation.HeaderCarrier(w.Header()))

		rw := &statusResponseWriter{
			ResponseWriter: w,
			statusCode:     http.StatusOK,
		}

		next.ServeHTTP(rw, r.WithContext(ctx))

		span.SetAttributes(semconv.HTTPResponseStatusCode(rw.statusCode))
		if rw.statusCode >= 500 {
			span.SetStatus(codes.Error, http.StatusText(rw.statusCode))
		} else {
			span.SetStatus(codes.Ok, "")
		}
	})
}
