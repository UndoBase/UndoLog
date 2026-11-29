// Package telemetry provides distributed tracing support for the UndoLog proxy.
package telemetry

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"os"
	"strings"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
)

// defaultServiceName is the service name used when OTEL_SERVICE_NAME is unset.
const defaultServiceName = "undolog-proxy"

// shutdownTimeout is the maximum time allowed for flushing pending spans on exit.
var shutdownTimeout = 5 * time.Second

// ExporterConfig captures parsed and validated OTLP exporter settings.
type ExporterConfig struct {
	Enabled  bool
	Target   string
	Insecure bool
	Headers  map[string]string
	Service  string
	RawAttrs string
}

// DeriveOTLPEndpoint inspects environment variables and returns the target endpoint.
// Traces-specific variables take precedence over generic OTLP variables.
func DeriveOTLPEndpoint(getenv func(string) string) (string, bool) {
	if ep := strings.TrimSpace(getenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")); ep != "" {
		return ep, true
	}
	if ep := strings.TrimSpace(getenv("OTEL_EXPORTER_OTLP_ENDPOINT")); ep != "" {
		return ep, true
	}
	return "", false
}

// ValidateEndpoint checks the endpoint format and determines target address and TLS requirements.
func ValidateEndpoint(raw, insecureEnv string) (target string, insecure bool, err error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", false, errors.New("OTLP endpoint cannot be empty")
	}

	isInsecure := strings.EqualFold(strings.TrimSpace(insecureEnv), "true")

	if strings.Contains(raw, "://") {
		u, err := url.Parse(raw)
		if err != nil {
			return "", false, fmt.Errorf("malformed OTLP endpoint URL: %w", err)
		}
		if u.Scheme != "http" && u.Scheme != "https" {
			return "", false, fmt.Errorf("unsupported OTLP scheme %q: only http and https are supported", u.Scheme)
		}
		if u.Host == "" {
			return "", false, errors.New("malformed OTLP endpoint: missing host")
		}
		if u.Path != "" && u.Path != "/" {
			return "", false, fmt.Errorf("OTLP gRPC endpoint must not contain a path component: %q", u.Path)
		}
		if u.Scheme == "http" && !strings.EqualFold(strings.TrimSpace(insecureEnv), "false") {
			isInsecure = true
		}
		target = u.Host
	} else {
		host, _, err := net.SplitHostPort(raw)
		if err != nil {
			if strings.Contains(raw, "[") || strings.Contains(raw, "]") {
				return "", false, fmt.Errorf("malformed OTLP endpoint target: %w", err)
			}
			host = raw
		}
		if host == "" {
			return "", false, errors.New("malformed OTLP endpoint: host cannot be empty")
		}
		target = raw
	}

	return target, isInsecure, nil
}

// ParseHeaders parses a comma-separated key=value header string per OTel specifications.
func ParseHeaders(raw string) (map[string]string, error) {
	raw = strings.TrimSpace(raw)
	headers := make(map[string]string)
	if raw == "" {
		return headers, nil
	}
	for _, pair := range strings.Split(raw, ",") {
		pair = strings.TrimSpace(pair)
		if pair == "" {
			continue
		}
		parts := strings.SplitN(pair, "=", 2)
		if len(parts) != 2 {
			return nil, fmt.Errorf("invalid OTLP header pair: %q (expected key=value)", pair)
		}
		k := strings.TrimSpace(parts[0])
		v := strings.TrimSpace(parts[1])
		if k == "" {
			return nil, fmt.Errorf("invalid OTLP header pair: empty key in %q", pair)
		}
		headers[k] = v
	}
	return headers, nil
}

// ParseExporterConfig extracts and validates configuration from environment variables.
func ParseExporterConfig(getenv func(string) string) (*ExporterConfig, error) {
	rawEndpoint, enabled := DeriveOTLPEndpoint(getenv)
	if !enabled {
		service := strings.TrimSpace(getenv("OTEL_SERVICE_NAME"))
		if service == "" {
			service = defaultServiceName
		}
		return &ExporterConfig{
			Enabled:  false,
			Service:  service,
			RawAttrs: strings.TrimSpace(getenv("OTEL_RESOURCE_ATTRIBUTES")),
		}, nil
	}

	insecureEnv := strings.TrimSpace(getenv("OTEL_EXPORTER_OTLP_TRACES_INSECURE"))
	if insecureEnv == "" {
		insecureEnv = strings.TrimSpace(getenv("OTEL_EXPORTER_OTLP_INSECURE"))
	}

	target, insecure, err := ValidateEndpoint(rawEndpoint, insecureEnv)
	if err != nil {
		return nil, err
	}

	rawHeaders := strings.TrimSpace(getenv("OTEL_EXPORTER_OTLP_TRACES_HEADERS"))
	if rawHeaders == "" {
		rawHeaders = strings.TrimSpace(getenv("OTEL_EXPORTER_OTLP_HEADERS"))
	}
	headers, err := ParseHeaders(rawHeaders)
	if err != nil {
		return nil, err
	}

	service := strings.TrimSpace(getenv("OTEL_SERVICE_NAME"))
	if service == "" {
		service = defaultServiceName
	}

	return &ExporterConfig{
		Enabled:  true,
		Target:   target,
		Insecure: insecure,
		Headers:  headers,
		Service:  service,
		RawAttrs: strings.TrimSpace(getenv("OTEL_RESOURCE_ATTRIBUTES")),
	}, nil
}

// buildResource constructs an OpenTelemetry resource with service name and environment attributes.
func buildResource(ctx context.Context, serviceName, rawAttrs string) (*resource.Resource, error) {
	attrs := []attribute.KeyValue{
		semconv.ServiceName(serviceName),
	}

	if rawAttrs != "" {
		for _, pair := range strings.Split(rawAttrs, ",") {
			pair = strings.TrimSpace(pair)
			if pair == "" {
				continue
			}
			parts := strings.SplitN(pair, "=", 2)
			if len(parts) == 2 {
				k := strings.TrimSpace(parts[0])
				v := strings.TrimSpace(parts[1])
				if k != "" {
					attrs = append(attrs, attribute.String(k, v))
				}
			}
		}
	}

	customRes, err := resource.New(ctx, resource.WithAttributes(attrs...))
	if err != nil {
		return resource.Default(), err
	}

	merged, err := resource.Merge(resource.Default(), customRes)
	if err != nil {
		return customRes, err
	}
	return merged, nil
}

// InitTracerProvider initializes the OpenTelemetry tracer provider from environment variables.
func InitTracerProvider(ctx context.Context, logger *slog.Logger) (*sdktrace.TracerProvider, func(), error) {
	return InitTracerProviderWithEnv(ctx, os.Getenv, logger)
}

// InitTracerProviderWithEnv initializes the OpenTelemetry tracer provider using the given env reader.
func InitTracerProviderWithEnv(ctx context.Context, getenv func(string) string, logger *slog.Logger) (*sdktrace.TracerProvider, func(), error) {
	cfg, err := ParseExporterConfig(getenv)
	if err != nil {
		return nil, nil, fmt.Errorf("validate OTLP exporter configuration: %w", err)
	}

	res, err := buildResource(ctx, cfg.Service, cfg.RawAttrs)
	if err != nil && logger != nil {
		logger.Warn("failed to build custom resource, using default", "error", err)
	}

	otel.SetTextMapPropagator(propagation.TraceContext{})

	var opts []sdktrace.TracerProviderOption
	opts = append(opts,
		sdktrace.WithSampler(sdktrace.ParentBased(sdktrace.AlwaysSample())),
		sdktrace.WithResource(res),
	)

	if cfg.Enabled {
		var grpcOpts []otlptracegrpc.Option
		grpcOpts = append(grpcOpts, otlptracegrpc.WithEndpoint(cfg.Target))
		if cfg.Insecure {
			grpcOpts = append(grpcOpts, otlptracegrpc.WithInsecure())
		}
		if len(cfg.Headers) > 0 {
			grpcOpts = append(grpcOpts, otlptracegrpc.WithHeaders(cfg.Headers))
		}

		exporter, err := otlptracegrpc.New(ctx, grpcOpts...)
		if err != nil {
			return nil, nil, fmt.Errorf("create OTLP gRPC exporter: %w", err)
		}

		bsp := sdktrace.NewBatchSpanProcessor(exporter)
		opts = append(opts, sdktrace.WithSpanProcessor(bsp))

		if logger != nil {
			// Log target and insecure setting; never log headers.
			logger.Info("configured OTLP trace export",
				"target", cfg.Target,
				"insecure", cfg.Insecure,
				"service_name", cfg.Service,
			)
		}
	}

	tp := sdktrace.NewTracerProvider(opts...)
	otel.SetTracerProvider(tp)

	shutdown := func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		defer cancel()
		if err := tp.Shutdown(shutdownCtx); err != nil && logger != nil {
			logger.Warn("failed to cleanly flush traces on shutdown", "error", err)
		}
	}

	return tp, shutdown, nil
}
