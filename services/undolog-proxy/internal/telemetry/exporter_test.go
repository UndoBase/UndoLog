package telemetry

import (
	"context"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/otel/trace"
)

func mapEnv(m map[string]string) func(string) string {
	return func(key string) string {
		return m[key]
	}
}

func TestDeriveOTLPEndpoint(t *testing.T) {
	cases := []struct {
		name         string
		env          map[string]string
		wantEndpoint string
		wantEnabled  bool
	}{
		{
			name:         "empty env",
			env:          map[string]string{},
			wantEndpoint: "",
			wantEnabled:  false,
		},
		{
			name: "generic endpoint",
			env: map[string]string{
				"OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:4317",
			},
			wantEndpoint: "http://localhost:4317",
			wantEnabled:  true,
		},
		{
			name: "traces endpoint takes precedence",
			env: map[string]string{
				"OTEL_EXPORTER_OTLP_ENDPOINT":        "http://generic:4317",
				"OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": "http://traces:4317",
			},
			wantEndpoint: "http://traces:4317",
			wantEnabled:  true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ep, enabled := DeriveOTLPEndpoint(mapEnv(tc.env))
			if ep != tc.wantEndpoint || enabled != tc.wantEnabled {
				t.Fatalf("got (%q, %v), want (%q, %v)", ep, enabled, tc.wantEndpoint, tc.wantEnabled)
			}
		})
	}
}

func TestValidateEndpoint(t *testing.T) {
	validCases := []struct {
		name         string
		raw          string
		insecureEnv  string
		wantTarget   string
		wantInsecure bool
	}{
		{
			name:         "http scheme defaults insecure",
			raw:          "http://localhost:4317",
			insecureEnv:  "",
			wantTarget:   "localhost:4317",
			wantInsecure: true,
		},
		{
			name:         "https scheme defaults secure",
			raw:          "https://collector.example.com:4317",
			insecureEnv:  "",
			wantTarget:   "collector.example.com:4317",
			wantInsecure: false,
		},
		{
			name:         "schemeless target with insecure true",
			raw:          "127.0.0.1:4317",
			insecureEnv:  "true",
			wantTarget:   "127.0.0.1:4317",
			wantInsecure: true,
		},
		{
			name:         "schemeless target with insecure false",
			raw:          "otel.internal:4317",
			insecureEnv:  "false",
			wantTarget:   "otel.internal:4317",
			wantInsecure: false,
		},
		{
			name:         "http scheme with root slash",
			raw:          "http://collector:4317/",
			insecureEnv:  "",
			wantTarget:   "collector:4317",
			wantInsecure: true,
		},
	}

	for _, tc := range validCases {
		t.Run(tc.name, func(t *testing.T) {
			target, insecure, err := ValidateEndpoint(tc.raw, tc.insecureEnv)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if target != tc.wantTarget || insecure != tc.wantInsecure {
				t.Fatalf("got (%q, %v), want (%q, %v)", target, insecure, tc.wantTarget, tc.wantInsecure)
			}
		})
	}

	invalidCases := []struct {
		name string
		raw  string
	}{
		{name: "empty endpoint", raw: ""},
		{name: "missing host in url", raw: "http://"},
		{name: "unsupported scheme", raw: "ftp://localhost:4317"},
		{name: "grpc endpoint with path", raw: "http://localhost:4317/v1/traces"},
		{name: "malformed bracket ipv6", raw: "http://[invalid:4317"},
	}

	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			target, _, err := ValidateEndpoint(tc.raw, "")
			if err == nil {
				t.Fatalf("expected validation error for %q, got target %q", tc.raw, target)
			}
		})
	}
}

func TestParseHeaders(t *testing.T) {
	cases := []struct {
		name        string
		raw         string
		wantHeaders map[string]string
		wantErr     bool
	}{
		{
			name:        "empty",
			raw:         "",
			wantHeaders: map[string]string{},
			wantErr:     false,
		},
		{
			name: "single header",
			raw:  "api-key=secret",
			wantHeaders: map[string]string{
				"api-key": "secret",
			},
			wantErr: false,
		},
		{
			name: "multiple headers with trimming",
			raw:  " Authorization = Bearer token123 , X-Custom = val456 ",
			wantHeaders: map[string]string{
				"Authorization": "Bearer token123",
				"X-Custom":      "val456",
			},
			wantErr: false,
		},
		{
			name:    "missing equal sign",
			raw:     "invalid-header",
			wantErr: true,
		},
		{
			name:    "empty key",
			raw:     "=value",
			wantErr: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			headers, err := ParseHeaders(tc.raw)
			if (err != nil) != tc.wantErr {
				t.Fatalf("ParseHeaders(%q) err = %v, wantErr = %v", tc.raw, err, tc.wantErr)
			}
			if !tc.wantErr {
				if len(headers) != len(tc.wantHeaders) {
					t.Fatalf("headers count = %d, want %d", len(headers), len(tc.wantHeaders))
				}
				for k, v := range tc.wantHeaders {
					if headers[k] != v {
						t.Errorf("header %q = %q, want %q", k, headers[k], v)
					}
				}
			}
		})
	}
}

func TestParseExporterConfig_TracesHeadersPrecedence(t *testing.T) {
	env := map[string]string{
		"OTEL_EXPORTER_OTLP_ENDPOINT":       "http://localhost:4317",
		"OTEL_EXPORTER_OTLP_HEADERS":        "k1=generic",
		"OTEL_EXPORTER_OTLP_TRACES_HEADERS": "k1=traces,k2=extra",
	}

	cfg, err := ParseExporterConfig(mapEnv(env))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if cfg.Headers["k1"] != "traces" || cfg.Headers["k2"] != "extra" {
		t.Fatalf("unexpected headers: %+v", cfg.Headers)
	}
}

func TestInitTracerProvider_UnsetEndpointKeepsNoExporter(t *testing.T) {
	tp, shutdown, err := InitTracerProviderWithEnv(context.Background(), mapEnv(map[string]string{}), nil)
	if err != nil {
		t.Fatalf("InitTracerProvider failed: %v", err)
	}
	defer shutdown()

	// Provider should work in-memory without making network calls.
	tracer := tp.Tracer("test")
	ctx, span := tracer.Start(context.Background(), "test-span")
	span.End()

	sc := span.SpanContext()
	if !sc.IsValid() {
		t.Fatal("expected valid span context even without exporter")
	}
	_ = ctx
}

func TestInitTracerProvider_ConfiguredEndpointInitializesBatchProcessor(t *testing.T) {
	origTimeout := shutdownTimeout
	shutdownTimeout = 200 * time.Millisecond
	defer func() { shutdownTimeout = origTimeout }()

	env := map[string]string{
		"OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:4317",
		"OTEL_SERVICE_NAME":           "proxy-service-test",
		"OTEL_RESOURCE_ATTRIBUTES":    "environment=staging,team=core",
	}

	tp, shutdown, err := InitTracerProviderWithEnv(context.Background(), mapEnv(env), nil)
	if err != nil {
		t.Fatalf("InitTracerProvider failed: %v", err)
	}
	defer shutdown()

	tracer := tp.Tracer("test")
	_, span := tracer.Start(context.Background(), "batch-span", trace.WithSpanKind(trace.SpanKindServer))
	span.End()

	if !span.SpanContext().IsValid() {
		t.Fatal("span context must be valid")
	}
}

func TestInitTracerProvider_MalformedEndpointFailsStartup(t *testing.T) {
	env := map[string]string{
		"OTEL_EXPORTER_OTLP_ENDPOINT": "http://",
	}

	_, _, err := InitTracerProviderWithEnv(context.Background(), mapEnv(env), nil)
	if err == nil {
		t.Fatal("expected startup error for malformed endpoint")
	}
	if !strings.Contains(err.Error(), "malformed OTLP endpoint") {
		t.Fatalf("unexpected error message: %v", err)
	}
}

func TestInitTracerProvider_ShutdownBoundedTimeout(t *testing.T) {
	origTimeout := shutdownTimeout
	shutdownTimeout = 300 * time.Millisecond
	defer func() { shutdownTimeout = origTimeout }()

	env := map[string]string{
		"OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:4317",
	}

	tp, shutdown, err := InitTracerProviderWithEnv(context.Background(), mapEnv(env), nil)
	if err != nil {
		t.Fatalf("InitTracerProvider failed: %v", err)
	}

	start := time.Now()
	shutdown()
	elapsed := time.Since(start)

	// Bounded shutdown must return within shutdown timeout plus tolerance.
	if elapsed > 1*time.Second {
		t.Fatalf("shutdown took %v, want <= 1s", elapsed)
	}
	_ = tp
}
