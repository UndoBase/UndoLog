package plugin

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"

	"undolog-proxy/internal/metrics"
)

// rateLimitRejectionsMetric counts requests the limiter rejected, published
// on GET /metrics.
const rateLimitRejectionsMetric = "undolog_proxy_rate_limit_rejections_total"

type digestCtxKey string

const (
	ctxKeyAPIKeyDigest digestCtxKey = "api_key_digest"
	ctxKeyOrgID        digestCtxKey = "org_id"
)

// WithAPIKeyDigest returns a context carrying the API key digest the limiter
// meters. The authentication middleware attaches it after the constant-time
// match, so the raw key never enters the context.
func WithAPIKeyDigest(ctx context.Context, digest string) context.Context {
	return context.WithValue(ctx, ctxKeyAPIKeyDigest, digest)
}

// APIKeyDigestFrom returns the digest identity the authentication middleware
// stored, or an empty string when the request carries none.
func APIKeyDigestFrom(ctx context.Context) string {
	if digest, ok := ctx.Value(ctxKeyAPIKeyDigest).(string); ok {
		return digest
	}
	return ""
}

// WithOrgID returns a context carrying the authenticated organization ID.
func WithOrgID(ctx context.Context, orgID string) context.Context {
	return context.WithValue(ctx, ctxKeyOrgID, orgID)
}

// OrgIDFrom returns the organization ID attached to the context, or empty string.
func OrgIDFrom(ctx context.Context) string {
	if orgID, ok := ctx.Value(ctxKeyOrgID).(string); ok {
		return orgID
	}
	return ""
}

// orgPolicy defines sustained refill rate and burst capacity for an organization.
type orgPolicy struct {
	rps   float64
	burst float64
}

// rateLimiter meters each resolved API key with its own token bucket, which
// is the proxy's only source of 429. When an organization policy is defined,
// requests are metered against a shared organization bucket instead of per-key.
type rateLimiter struct {
	mu          sync.Mutex
	rps         float64
	burst       float64
	buckets     map[string]*tokenBucket
	orgPolicies map[string]*orgPolicy
	orgBuckets  map[string]*tokenBucket
	rejections  *metrics.Counter
}

// tokenBucket holds one key's remaining capacity and the time of its last
// refill.
type tokenBucket struct {
	tokens     float64
	refilledAt time.Time
}

// NewRateLimiter builds the rate limiter. rps is the sustained refill
// rate in requests per second and burst the bucket size; LoadConfig enforces
// that both are positive or both are zero, because a positive rate with a
// zero bucket would reject every request. reg must not be nil: it is where
// rejections are counted for /metrics. The proxy mounts the limiter when
// the rate is configured, independently of UNDOLOG_PROXY_PLUGINS, so it
// always ships first in the chain.
func NewRateLimiter(rps float64, burst int, reg *metrics.Registry) Plugin {
	return &rateLimiter{
		rps:         rps,
		burst:       float64(burst),
		buckets:     make(map[string]*tokenBucket),
		orgPolicies: make(map[string]*orgPolicy),
		orgBuckets:  make(map[string]*tokenBucket),
		rejections:  reg.Counter(rateLimitRejectionsMetric, "Requests rejected by the per-key rate limiter"),
	}
}

// Name identifies the limiter in rejection log lines; it is mounted by
// configuration and is not selectable through UNDOLOG_PROXY_PLUGINS.
func (l *rateLimiter) Name() string { return "ratelimit" }

// Before consumes one token from the request's key or organization bucket.
// An exhausted bucket answers 429 with Retry-After holding the wait in whole seconds.
// Requests without an identity or organization are not metered.
func (l *rateLimiter) Before(r *http.Request) Decision {
	orgID := OrgIDFrom(r.Context())
	identity := APIKeyDigestFrom(r.Context())
	if orgID == "" && identity == "" {
		return Decision{}
	}
	wait, allowed := l.allow(orgID, identity, time.Now())
	if allowed {
		return Decision{}
	}
	l.rejections.Add(1)
	return Decision{
		Status: http.StatusTooManyRequests,
		Reason: "rate limit exceeded",
		Headers: map[string]string{
			"Retry-After": strconv.Itoa(wait),
		},
	}
}

// After leaves the response untouched: the limiter only meters requests, and
// the interface requires the hook to exist.
func (l *rateLimiter) After(http.ResponseWriter, *http.Request) {}

// SetLimit applies a new sustained rate and bucket size to every key at its
// next request. Existing tokens clamp to the new bucket size immediately, so
// a lowered burst cannot be spent down from the old one, and a zero rate
// disables metering exactly as it does at startup. The watcher calls it with
// a pair LoadConfig has already validated as both zero or both positive.
func (l *rateLimiter) SetLimit(rps float64, burst int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.rps = rps
	l.burst = float64(burst)
	for _, b := range l.buckets {
		b.tokens = min(b.tokens, l.burst)
	}
}

// SetOrgLimit applies an organization-scoped rate limit policy. Setting rps and
// burst to 0 removes the policy override and restores the global limit for that
// tenant. Both values must be positive or both zero; negative, NaN, and
// infinite values are rejected. When lowering burst, existing token balances
// are clamped immediately.
func (l *rateLimiter) SetOrgLimit(orgID string, rps float64, burst int) error {
	if orgID == "" {
		return errors.New("org_id is required")
	}
	if math.IsNaN(rps) || math.IsInf(rps, 0) || rps < 0 || burst < 0 {
		return errors.New("rps and burst must not be negative, NaN, or infinite")
	}
	if (rps == 0 && burst > 0) || (rps > 0 && burst == 0) {
		return errors.New("rps and burst must both be positive or both zero")
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	if rps == 0 && burst == 0 {
		delete(l.orgPolicies, orgID)
		delete(l.orgBuckets, orgID)
		return nil
	}

	l.orgPolicies[orgID] = &orgPolicy{
		rps:   rps,
		burst: float64(burst),
	}
	if b, ok := l.orgBuckets[orgID]; ok {
		b.tokens = min(b.tokens, float64(burst))
	}
	return nil
}

// allow takes one token for organization or key identity at the given time and
// reports the wait in whole seconds when the bucket is empty. When an organization
// policy exists, it meters against the organization bucket; otherwise it falls back
// to the per-key bucket with the global limit.
func (l *rateLimiter) allow(orgID, identity string, now time.Time) (int, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()

	// 1. Organization policy override
	if orgID != "" {
		if policy, ok := l.orgPolicies[orgID]; ok {
			b, ok := l.orgBuckets[orgID]
			if !ok {
				b = &tokenBucket{tokens: policy.burst, refilledAt: now}
				l.orgBuckets[orgID] = b
			} else if elapsed := now.Sub(b.refilledAt); elapsed > 0 {
				b.tokens = min(policy.burst, b.tokens+elapsed.Seconds()*policy.rps)
				b.refilledAt = now
			}
			if b.tokens >= 1 {
				b.tokens--
				return 0, true
			}
			wait := math.Ceil((1 - b.tokens) / policy.rps)
			if wait < 1 {
				wait = 1
			}
			return int(wait), false
		}
	}

	// 2. Global per-key limiter fallback
	if identity == "" || l.rps <= 0 {
		return 0, true
	}
	b, ok := l.buckets[identity]
	if !ok {
		b = &tokenBucket{tokens: l.burst, refilledAt: now}
		l.buckets[identity] = b
	} else if elapsed := now.Sub(b.refilledAt); elapsed > 0 {
		b.tokens = min(l.burst, b.tokens+elapsed.Seconds()*l.rps)
		b.refilledAt = now
	}
	if b.tokens >= 1 {
		b.tokens--
		return 0, true
	}
	wait := math.Ceil((1 - b.tokens) / l.rps)
	if wait < 1 {
		wait = 1
	}
	return int(wait), false
}
