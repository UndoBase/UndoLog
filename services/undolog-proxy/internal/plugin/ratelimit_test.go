// Package plugin tests the rate limiter: burst accounting, lazy
// refill, per-key isolation, organization policy overrides, concurrent safety,
// live limit updates, the rejection counter on /metrics, and the digest identity
// contract with the authentication middleware.
package plugin

import (
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"undolog-proxy/internal/metrics"
)

// meteredRequest returns a request carrying the digest identity the
// authentication middleware attaches, as the chain sees it.
func meteredRequest(digest string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/approvals", nil)
	return r.WithContext(WithAPIKeyDigest(r.Context(), digest))
}

// meteredOrgRequest returns a request carrying both organization and key digest.
func meteredOrgRequest(orgID, digest string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/approvals", nil)
	ctx := WithAPIKeyDigest(r.Context(), digest)
	ctx = WithOrgID(ctx, orgID)
	return r.WithContext(ctx)
}

// TestRateLimiterAllowsBurstThenRejects verifies a fresh bucket serves the
// full burst and the next request is rejected with the whole-second wait.
func TestRateLimiterAllowsBurstThenRejects(t *testing.T) {
	limiter := NewRateLimiter(1, 2, metrics.NewRegistry()).(*rateLimiter)
	now := time.Now()

	for i := 1; i <= 2; i++ {
		wait, allowed := limiter.allow("", "digest-a", now)
		if !allowed {
			t.Fatalf("request %d within burst must pass, wait=%d", i, wait)
		}
	}
	wait, allowed := limiter.allow("", "digest-a", now)
	if allowed {
		t.Fatal("request over the burst must be rejected")
	}
	if wait != 1 {
		t.Fatalf("wait = %d seconds, want 1 at 1 rps", wait)
	}
}

// TestRateLimiterBeforeRejectsWithRetryAfter verifies the full hook contract:
// the first request passes, the exhausted one returns a 429 decision with a
// Retry-After header, and the rejection reaches the metrics registry.
func TestRateLimiterBeforeRejectsWithRetryAfter(t *testing.T) {
	registry := metrics.NewRegistry()
	limiter := NewRateLimiter(0.5, 1, registry)
	r := meteredRequest("digest-a")

	if d := limiter.Before(r); d.Reason != "" || d.Status != 0 {
		t.Fatalf("first request must pass, got %+v", d)
	}
	d := limiter.Before(r)
	if d.Status != http.StatusTooManyRequests {
		t.Fatalf("status = %d, want 429", d.Status)
	}
	if d.Reason == "" {
		t.Fatal("rejection must carry a reason")
	}
	if got := d.Headers["Retry-After"]; got != "2" {
		t.Fatalf("Retry-After = %q, want 2 seconds at 0.5 rps", got)
	}
	if body := registry.Render(); !strings.Contains(body, "undolog_proxy_rate_limit_rejections_total 1") {
		t.Fatalf("rejection counter missing from metrics:\n%s", body)
	}
}

// TestRateLimiterRefillsOverTime verifies lazy refill: an empty bucket earns
// tokens with elapsed time and blocks again after spending them.
func TestRateLimiterRefillsOverTime(t *testing.T) {
	limiter := NewRateLimiter(2, 1, metrics.NewRegistry()).(*rateLimiter)
	start := time.Now()

	if _, allowed := limiter.allow("", "digest-a", start); !allowed {
		t.Fatal("first request must pass")
	}
	if wait, allowed := limiter.allow("", "digest-a", start); allowed || wait != 1 {
		t.Fatalf("immediate retry: allowed=%v wait=%d, want rejected with wait 1", allowed, wait)
	}
	// Half a second at 2 rps earns exactly one token.
	if _, allowed := limiter.allow("", "digest-a", start.Add(500*time.Millisecond)); !allowed {
		t.Fatal("request after refill must pass")
	}
	if _, allowed := limiter.allow("", "digest-a", start.Add(500*time.Millisecond)); allowed {
		t.Fatal("request after spending the refilled token must be rejected")
	}
}

// TestRateLimiterMetersKeysIndependently verifies exhausting one key's
// bucket leaves every other key at its own full burst.
func TestRateLimiterMetersKeysIndependently(t *testing.T) {
	limiter := NewRateLimiter(1, 1, metrics.NewRegistry()).(*rateLimiter)
	now := time.Now()

	if _, allowed := limiter.allow("", "digest-a", now); !allowed {
		t.Fatal("digest-a first request must pass")
	}
	if _, allowed := limiter.allow("", "digest-a", now); allowed {
		t.Fatal("digest-a over the burst must be rejected")
	}
	if _, allowed := limiter.allow("", "digest-b", now); !allowed {
		t.Fatal("digest-b must have its own full bucket")
	}
}

// TestRateLimiterAllowsRequestsWithoutIdentity verifies the hook does not
// meter requests the authentication middleware never resolved: the chain
// mounts after auth, so those requests cannot be attributed to a key.
func TestRateLimiterAllowsRequestsWithoutIdentity(t *testing.T) {
	limiter := NewRateLimiter(1, 1, metrics.NewRegistry())
	r := httptest.NewRequest(http.MethodGet, "/approvals", nil)

	if d := limiter.Before(r); d.Reason != "" || d.Status != 0 {
		t.Fatalf("request without identity must pass, got %+v", d)
	}
}

// TestRateLimiterConcurrentAllowIsRaceFree verifies concurrent requests for
// one key are serialized by the bucket lock and admit exactly the burst.
// The suite runs under -race, so this doubles as the data race check.
func TestRateLimiterConcurrentAllowIsRaceFree(t *testing.T) {
	const burst = 8
	limiter := NewRateLimiter(0.001, burst, metrics.NewRegistry()).(*rateLimiter)
	now := time.Now()

	var allowed atomic.Int64
	var wg sync.WaitGroup
	for i := 0; i < 32; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, ok := limiter.allow("", "digest-a", now); ok {
				allowed.Add(1)
			}
		}()
	}
	wg.Wait()

	if got := allowed.Load(); got != burst {
		t.Fatalf("allowed = %d, want exactly the burst of %d", got, burst)
	}
}

// TestRateLimiterSetLimitClampsBuckets verifies a live update applies at the
// next request: tokens above the new bucket size clamp immediately, so a
// lowered burst cannot be spent down from the old one, and the next refill
// runs at the new rate.
func TestRateLimiterSetLimitClampsBuckets(t *testing.T) {
	limiter := NewRateLimiter(100, 10, metrics.NewRegistry()).(*rateLimiter)
	now := time.Now()

	if _, allowed := limiter.allow("", "digest-a", now); !allowed {
		t.Fatal("first request must pass")
	}
	limiter.SetLimit(1, 2)

	// The bucket holds nine tokens; the new size of two must clamp it, so
	// exactly two more requests pass at the same instant.
	for i := 1; i <= 2; i++ {
		if _, allowed := limiter.allow("", "digest-a", now); !allowed {
			t.Fatalf("request %d within the new burst must pass", i)
		}
	}
	wait, allowed := limiter.allow("", "digest-a", now)
	if allowed {
		t.Fatal("request over the new burst must be rejected")
	}
	if wait != 1 {
		t.Fatalf("wait = %d seconds, want 1 at the new 1 rps", wait)
	}
}

// TestRateLimiterSetLimitZeroDisables verifies a reload that zeroes the pair
// stops metering every key, including buckets already drawn down, matching
// an unset limit at startup, and that a positive pair meters again.
func TestRateLimiterSetLimitZeroDisables(t *testing.T) {
	limiter := NewRateLimiter(1, 1, metrics.NewRegistry()).(*rateLimiter)
	now := time.Now()

	if _, allowed := limiter.allow("", "digest-a", now); !allowed {
		t.Fatal("first request must pass")
	}
	limiter.SetLimit(0, 0)
	for i := 1; i <= 5; i++ {
		if _, allowed := limiter.allow("", "digest-a", now); !allowed {
			t.Fatalf("request %d must pass while the limiter is off", i)
		}
	}

	limiter.SetLimit(100, 1)
	if _, allowed := limiter.allow("", "digest-b", now); !allowed {
		t.Fatal("a fresh key must pass with the re-enabled limit")
	}
	if _, allowed := limiter.allow("", "digest-b", now); allowed {
		t.Fatal("the re-enabled limit must meter the key again")
	}
}

// TestRateLimiterOrgPolicyOverridesGlobal verifies an organization policy
// takes precedence over the global per-key limit and meters through the org bucket.
func TestRateLimiterOrgPolicyOverridesGlobal(t *testing.T) {
	limiter := NewRateLimiter(1, 1, metrics.NewRegistry()).(*rateLimiter)
	now := time.Now()

	// Configure org-override with burst 3 at 5 rps.
	err := limiter.SetOrgLimit("org-vip", 5, 3)
	if err != nil {
		t.Fatalf("SetOrgLimit failed: %v", err)
	}

	// org-vip gets its full burst of 3 across distinct API keys.
	for i := 1; i <= 3; i++ {
		key := "digest-" + string(rune('a'+i))
		if _, allowed := limiter.allow("org-vip", key, now); !allowed {
			t.Fatalf("request %d within org burst must pass", i)
		}
	}
	if _, allowed := limiter.allow("org-vip", "digest-z", now); allowed {
		t.Fatal("request over org burst must be rejected")
	}

	// Another organization without override still uses the global limit of 1.
	if _, allowed := limiter.allow("org-standard", "digest-std-1", now); !allowed {
		t.Fatal("org-standard first request must pass global limit")
	}
	if _, allowed := limiter.allow("org-standard", "digest-std-1", now); allowed {
		t.Fatal("org-standard second request must be rejected under global limit")
	}
}

// TestRateLimiterOrgIsolation verifies throttling one organization does not
// deplete or affect the rate limit capacity of another organization.
func TestRateLimiterOrgIsolation(t *testing.T) {
	limiter := NewRateLimiter(10, 2, metrics.NewRegistry()).(*rateLimiter)
	now := time.Now()

	_ = limiter.SetOrgLimit("org-1", 1, 2)
	_ = limiter.SetOrgLimit("org-2", 1, 2)

	// Exhaust org-1 completely.
	for i := 0; i < 2; i++ {
		if _, allowed := limiter.allow("org-1", "key-1", now); !allowed {
			t.Fatalf("org-1 request %d must pass", i)
		}
	}
	if _, allowed := limiter.allow("org-1", "key-1", now); allowed {
		t.Fatal("org-1 must be exhausted")
	}

	// org-2 must still have its full burst available.
	for i := 0; i < 2; i++ {
		if _, allowed := limiter.allow("org-2", "key-2", now); !allowed {
			t.Fatalf("org-2 request %d must pass despite org-1 exhaustion", i)
		}
	}
}

// TestRateLimiterOrgPolicyClampsLoweredBurst verifies that lowering burst
// on an active organization policy clamps the existing balance immediately.
func TestRateLimiterOrgPolicyClampsLoweredBurst(t *testing.T) {
	limiter := NewRateLimiter(10, 10, metrics.NewRegistry()).(*rateLimiter)
	now := time.Now()

	_ = limiter.SetOrgLimit("org-1", 100, 10)
	if _, allowed := limiter.allow("org-1", "key-1", now); !allowed {
		t.Fatal("first request must pass")
	}

	// 9 tokens remaining; clamp to 2.
	_ = limiter.SetOrgLimit("org-1", 1, 2)

	for i := 1; i <= 2; i++ {
		if _, allowed := limiter.allow("org-1", "key-1", now); !allowed {
			t.Fatalf("request %d within clamped burst must pass", i)
		}
	}
	if _, allowed := limiter.allow("org-1", "key-1", now); allowed {
		t.Fatal("request over clamped burst must be rejected")
	}
}

// TestRateLimiterOrgPolicyZeroZeroRestoresGlobal verifies that setting 0/0
// deletes the organization policy override and restores the tenant to the global rate.
func TestRateLimiterOrgPolicyZeroZeroRestoresGlobal(t *testing.T) {
	limiter := NewRateLimiter(1, 1, metrics.NewRegistry()).(*rateLimiter)
	now := time.Now()

	_ = limiter.SetOrgLimit("org-1", 50, 5)
	for i := 0; i < 5; i++ {
		if _, allowed := limiter.allow("org-1", "key-1", now); !allowed {
			t.Fatalf("request %d must pass under org override", i)
		}
	}

	// Remove override.
	_ = limiter.SetOrgLimit("org-1", 0, 0)

	// Now under global limit (rps=1, burst=1).
	if _, allowed := limiter.allow("org-1", "key-2", now); !allowed {
		t.Fatal("request must pass under fresh global bucket")
	}
	if _, allowed := limiter.allow("org-1", "key-2", now); allowed {
		t.Fatal("second request under global limit must be rejected")
	}
}

// TestRateLimiterSetOrgLimitValidation verifies SetOrgLimit parameter validation.
func TestRateLimiterSetOrgLimitValidation(t *testing.T) {
	limiter := NewRateLimiter(1, 1, metrics.NewRegistry()).(*rateLimiter)

	cases := []struct {
		name    string
		orgID   string
		rps     float64
		burst   int
		wantErr bool
	}{
		{name: "empty orgID", orgID: "", rps: 10, burst: 10, wantErr: true},
		{name: "negative rps", orgID: "org-1", rps: -1, burst: 10, wantErr: true},
		{name: "negative burst", orgID: "org-1", rps: 10, burst: -1, wantErr: true},
		{name: "NaN rps", orgID: "org-1", rps: math.NaN(), burst: 10, wantErr: true},
		{name: "Inf rps", orgID: "org-1", rps: math.Inf(1), burst: 10, wantErr: true},
		{name: "rps positive burst zero", orgID: "org-1", rps: 10, burst: 0, wantErr: true},
		{name: "rps zero burst positive", orgID: "org-1", rps: 0, burst: 10, wantErr: true},
		{name: "both zero (remove)", orgID: "org-1", rps: 0, burst: 0, wantErr: false},
		{name: "both positive (set)", orgID: "org-1", rps: 25.5, burst: 50, wantErr: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := limiter.SetOrgLimit(tc.orgID, tc.rps, tc.burst)
			if (err != nil) != tc.wantErr {
				t.Fatalf("SetOrgLimit(%q, %v, %d) err = %v, wantErr = %v", tc.orgID, tc.rps, tc.burst, err, tc.wantErr)
			}
		})
	}
}

// TestRateLimiterBeforeWithOrgPolicy verifies the Before middleware hook with org policies.
func TestRateLimiterBeforeWithOrgPolicy(t *testing.T) {
	limiter := NewRateLimiter(1, 1, metrics.NewRegistry()).(*rateLimiter)
	_ = limiter.SetOrgLimit("org-1", 10, 2)

	r1 := meteredOrgRequest("org-1", "digest-1")
	if d := limiter.Before(r1); d.Status != 0 {
		t.Fatalf("first request should pass, got %+v", d)
	}
	r2 := meteredOrgRequest("org-1", "digest-2")
	if d := limiter.Before(r2); d.Status != 0 {
		t.Fatalf("second request should pass, got %+v", d)
	}
	r3 := meteredOrgRequest("org-1", "digest-3")
	if d := limiter.Before(r3); d.Status != http.StatusTooManyRequests {
		t.Fatalf("third request exceeding burst 2 should get 429, got %d", d.Status)
	}
}
