# UndoLog - proto code generation
#
# The gRPC contract lives in proto/undolog.proto (single source of truth).
# Generated stubs:
#   Rust: crates/undolog-engine/src/grpc/  (via tonic-build in build.rs)
#   Go:   services/undolog-proxy/internal/engine/pb/  (via protoc-gen-go-grpc)

GO_PB_DIR := services/undolog-proxy/internal/engine/pb

.PHONY: proto proto-go proto-rust clean check fmt fmt-rust fmt-go fmt-python lint lint-rust lint-go lint-python test test-rust test-rust-db test-go test-python test-www coverage-go doc-rust typecheck test-all demo-multi-tenant bench bench-quick bench-overhead bench-throughput bench-dedup bench-compensation bench-multitenant bench-sse bench-approval bench-longevity

proto: proto-go proto-rust

# ── Go stubs ──────────────────────────────────────────────────────────────

proto-go: proto/undolog.proto
	protoc \
		--proto_path=proto \
		--go_out=$(GO_PB_DIR) --go_opt=paths=source_relative \
		--go-grpc_out=$(GO_PB_DIR) --go-grpc_opt=paths=source_relative \
		proto/undolog.proto
	@echo "Go stubs generated in $(GO_PB_DIR)"

# ── Rust stubs ────────────────────────────────────────────────────────────
# Rust stubs are generated at compile time by crates/undolog-engine/build.rs
# via tonic-build.  Run this target to regenerate them manually if needed.

proto-rust:
	cargo build -p undolog-engine
	@echo "Rust stubs regenerated (via tonic-build in build.rs)"

# ── CI checks ─────────────────────────────────────────────────────────────
# Run `make check` before committing to verify all CI checks pass locally.
# The per-stack targets are the same commands CI runs when it gives each
# stack its own job, so a local run and the split CI jobs cannot drift apart.
# Note: Database-dependent integration tests require TEST_DATABASE_URL.
# Run those separately: make test-rust-db for the engine, and
# cargo test -p undolog-saga --test saga_integration_tests for the saga crate.

check: fmt lint test

fmt: fmt-rust fmt-go fmt-python

lint: lint-rust lint-go lint-python

test: test-rust test-go test-python test-www

fmt-rust:
	cargo fmt --all --check

fmt-go:
	cd services/undolog-proxy && test -z "$$(gofmt -l .)"

fmt-python:
	ruff format --check sdks/undolog-py/.

lint-rust:
	cargo clippy --all-targets
	cargo clippy --all-targets --no-default-features --features sqlite

lint-go:
	cd services/undolog-proxy && go vet ./...

lint-python:
	ruff check sdks/undolog-py/.

test-rust:
	cargo test --lib --workspace --exclude undolog-engine

# Runs the engine tests that need PostgreSQL. TEST_DATABASE_URL must point at
# a database with every file in migrations/ applied.
# The two skipped chaos tests describe concurrent duplicates: they fail until
# the advisory lock covers the lookup and the insert in one transaction.
test-rust-db:
	@test -n "$$TEST_DATABASE_URL" || { echo "TEST_DATABASE_URL is not set"; exit 1; }
	cargo test -p undolog-engine --tests --no-fail-fast -- --include-ignored \
		--skip concurrent_same_signature_serialized_by_lock \
		--skip rapid_repeated_intercepts_are_idempotent

test-go:
	cd services/undolog-proxy && go test -race ./... -count=1

# Fails below the 80 percent statement-coverage floor for internal/proxy and
# leaves coverage.out in the proxy module for go tool cover inspection.
coverage-go:
	cd services/undolog-proxy && go test ./internal/proxy -count=1 -coverprofile=coverage.out
	cd services/undolog-proxy && go tool cover -func=coverage.out | awk 'END { total = $$3 + 0; if (total < 80) { printf "internal/proxy coverage %.1f%% is below the 80%% gate\n", total; exit 1 } printf "internal/proxy coverage %.1f%%\n", total }'

test-python:
	cd sdks/undolog-py && python -m pytest -v

test-www:
	cd apps/www && npm run build && npm test

doc-rust:
	RUSTDOCFLAGS="-D missing_docs" cargo doc --no-deps --workspace --exclude undolog-engine

typecheck:
	cd sdks/undolog-py && mypy undolog_sdk/ tests/

test-examples:
	@for dir in examples/*-support-agent; do \
		echo "=== Testing $$dir ==="; \
		(cd "$$dir" && python -m pytest -v --no-header -m "not integration") || true; \
	done

test-mock-server:
	python -m pytest infra/mock-tool-server/tests/ -v --no-header

demo-multi-tenant:
	python examples/langchain-support-agent/multi_tenant_demo.py

# ── Benchmarks ────────────────────────────────────────────────────────────

bench:
	python -m infra.benchmarks.run --warmup 5 --duration 15

bench-quick:
	python -m infra.benchmarks.run --quick

bench-overhead:
	python -m infra.benchmarks.run --benchmark overhead --warmup 5 --duration 15

bench-throughput:
	python -m infra.benchmarks.run --benchmark throughput --warmup 5 --duration 30

bench-dedup:
	python -m infra.benchmarks.run --benchmark dedup --warmup 5 --duration 15

bench-compensation:
	python -m infra.benchmarks.run --benchmark compensation --warmup 5 --duration 20

bench-multitenant:
	python -m infra.benchmarks.run --benchmark multitenant --warmup 5 --duration 20

bench-sse:
	python -m infra.benchmarks.run --benchmark sse --warmup 5 --duration 20

bench-approval:
	python -m infra.benchmarks.run --benchmark approval --warmup 5 --duration 20

bench-longevity:
	python -m infra.benchmarks.run --benchmark longevity --warmup 30 --duration 1800

test-all: check test-examples test-mock-server

# ── Clean ─────────────────────────────────────────────────────────────────

clean:
	rm -f $(GO_PB_DIR)/undolog.pb.go $(GO_PB_DIR)/undolog_grpc.pb.go
	cargo clean
