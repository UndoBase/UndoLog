# Changelog

All notable changes to UndoLog are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Proxy: added OpenTelemetry OTLP trace export supporting standard OTEL
  environment variables.

- Proxy: added OpenTelemetry ingress middleware creating server spans and
  propagating W3C trace context.

- Proxy: added organization-scoped rate limit policy overrides and admin
  configuration endpoint.

- Proxy: added monotonic SSE event IDs and in-memory replay buffer for
  reconnecting clients via Last-Event-ID header.

- Proxy: added TLS and mTLS client credentials support for the engine
  gRPC transport.

- Engine: added optional transport TLS and mutual TLS authentication for
  the gRPC service.

- Proxy: added engine point lookup fallback on approval cache misses to
  prevent duplicate execution of resolved approvals.

- Engine: added GetApproval gRPC RPC and extended ApprovalRecord with
  resolution state, timestamp, and approved arguments.

- SDK: added UndoLogAdminClient and dedicated dead-letter admin MCP tools
  in TypeScript SDK.

- Proxy: added administrative REST endpoints for retrying and skipping
  failed dead-letter records.

- Proxy: added admin API key configuration, role-based authorization,
  and dead-letter listing endpoint.

- Engine: added gRPC RPCs for listing, retrying, and skipping dead-letter
  records with organization-scoped authorization.

- Documentation: added ADR 0023 defining transport TLS and optional mTLS
  for proxy-to-engine gRPC communication.

- Documentation: added ADR 0022 defining admin API key configuration, roles,
  and route authorization boundaries for the proxy.

- SDK: added structured error taxonomy covering all 13 error codes with
  code identifiers, details dictionaries, and troubleshooting runbook URLs.

- SDK: enhanced Semantic Kernel auto-instrumentation with plugin function
  discovery, un-annotated tool categorization, and approval handling.

- SDK: enhanced LlamaIndex auto-instrumentation with agent tool binding,
  un-annotated tool categorization, and approval event handling.

- SDK: enhanced CrewAI auto-instrumentation with automated agent toolset
  discovery, un-annotated tool categorization, and approval handling.

- SDK: enhanced LangGraph auto-instrumentation with RunnableConfig session
  injection, interrupt event mapping, and un-annotated tool logging.

- SDK: extended compensation test harness with network failure injection,
  exponential backoff assertions, and dead-letter state recording.

- SDK: added direct module execution entry point for ``undolog_sdk.dev``
  and introduced ``--auto-approve`` flag for headless integration runs.
- SDK: added ``createTestSaga`` harness in ``@undolog/sdk/testing`` to
  simulate multi-step saga compensation workflows, LIFO rollbacks, and
  irreversible approval gates in memory without external dependencies.
- SDK: added ``wrapVercelAITools`` to automatically instrument Vercel
  AI SDK tool sets with UndoLog effect tracking, approval gating, and
  session lifecycle management.
- SDK: added ``wrapLangChainAgent`` to instrument LangChain agents and
  executors, intercepting tool executions and preserving schema metadata.
- SDK: added ``wrapMastraAgent`` for one-line instrumentation of Mastra
  agents, capturing tool execution effects into the UndoLog journal.
- SDK: added ``registerUndologMcpTool`` in ``@undolog/sdk/mcp`` to
  simplify exposing UndoLog-protected tools on Model Context Protocol
  (MCP) servers.
- Test: added cross-process canonical JSON fuzz verification matrix in
  CI validating 5,000 randomized payloads across TypeScript, Python,
  Go, and Rust runtimes.
- SDK: added ``docsUrl`` property to ``UndoLogError`` classes linking
  each error code directly to its documentation troubleshooting runbook.

- Documentation: added a TypeScript quickstart, a guide to integrating the
  Vercel AI SDK, LangChain.js, Mastra, and OpenAI function calling, and a
  TypeScript SDK API reference.

- Documentation: added Troubleshooting, Runbooks, and Design sections to
  the site navigation, and listed six guides and reference pages that had
  no sidebar entry.

- Website: added tests for the built site that check every link, anchor,
  and highlighted code block, and that every docs page is in the
  navigation, run by ``make test-www``.

- Website: added icons and landing page descriptions for the
  Troubleshooting, Runbooks, and Design docs sections.

- SDK: added a check, run in CI and before every npm release, that
  installs the packed TypeScript SDK without its optional peer
  dependencies and imports it.

### Changed

- SDK: bumped TypeScript SDK (``@undolog/sdk``) to 0.1.1.

- SDK: bumped TypeScript SDK (``@undolog/sdk``) to 0.1.2.

- SDK: bumped Python SDK (``undolog-sdk``) to 0.1.1.

- Documentation: rewrote the root README around the tier model, with a
  framework support table and quickstarts for Python and TypeScript.

- Website: redesigned the home page, added a How it works walkthrough, a
  light theme, Python and TypeScript code tabs, and a styled 404 page.

- SDK: bumped TypeScript SDK (``@undolog/sdk``) to 0.1.3.

### Removed

- Website: removed the ``lucide-react`` and ``prism-react-renderer``
  dependencies, which the redesigned pages no longer use.

- SDK: removed the framework integrations from the ``@undolog/sdk`` root
  export. Import them from ``@undolog/sdk/vercel-ai-sdk``,
  ``@undolog/sdk/langchain``, and ``@undolog/sdk/mastra``, as in 0.1.1.

### Fixed

- Engine: identical calls that arrive at the same moment now run the tool
  exactly once. The signature lock, the lookup and every write share one
  transaction, so the other callers wait or receive the same approval
  request, and a failed registration leaves no partial effect behind.
  ``AdvisoryLockTimeout`` is now retryable and the proxy answers 503.

- Engine: retried calls are now answered by the state of the recorded
  effect. A retry keeps a pending approval usable, runs a failed call
  again, and waits for a call that is still executing. Before, each of
  these returned an empty success or an error that never cleared.

- Engine: synchronized standalone migration CLI with migration 0005 to
  ensure dead-letter queue table is created on clean databases.

- SDK: aligned local development server Server-Sent Events and SQLite
  journal schema with the UndoLog proxy wire contract.
- SDK: added missing-session runtime guard raising ``MissingSessionError``
  and synchronized step counter for concurrent calls in Python SDK.
- SDK: added missing-session runtime guard throwing ``MissingSessionError``
  and synchronized step counter for concurrent tool invocations.

- SDK: fixed TypeScript ``wrapTool`` re-running a tool when the server
  replays a committed call; it now returns the cached output, as the
  Python SDK does. ``UndoLogClient.commit`` sends the tool result so it
  can be replayed, and replayed effects expose ``cachedResult``.

- SDK: fixed the troubleshooting link on every SDK error, which pointed
  at a domain that does not resolve. ``docsUrl`` and ``runbook_url`` now
  open the error code page of each SDK at the heading for the code.

- Documentation: fixed a contributing guide link to a renamed heading.

- Documentation: removed an unreachable contact address from the code of
  conduct.

- Documentation: fixed the SDK error code pages linking to anchors that
  did not exist, and updated the runbook URL printed for each error.

- Website: fixed docs heading anchors and code highlighting that the HTML
  sanitizer stripped, and links to repository files, including
  non-markdown files inside ``docs/``, that pointed at missing pages.

- SDK: fixed importing ``@undolog/sdk`` 0.1.2, which failed unless the
  optional ``@langchain/core`` peer dependency was installed.

- Website: fixed the GitHub header link sitting higher than the other
  links, and the page shifting when switching between the Python and
  TypeScript code samples.

### Security

- Security: upgraded minimatch to 11.0.1 in TypeScript SDK overrides,
  resolving potential denial of service via globparts amplification.
- Security: upgraded certifi to 2026.10.23 in Python SDK dependencies,
  removing compromised emSign intermediate CA keys from trust store.
- Security: upgraded @hono/node-server to 2.1.3 in TypeScript SDK,
  resolving serveStatic middleware authorization bypass vulnerability.
- Security: upgraded fast-uri in TypeScript SDK overrides, resolving
  URI scheme spoofing, host confusion, and relative path traversal risks.
- Security: upgraded Next.js and sharp in apps/www, resolving Windows
  and AVIF image optimization RCEs and libheif decoding vulnerabilities.

## [0.1.0] - 2026-10-20

### Added

- Documentation: added ADR 0008 defining the cross-language canonical JSON
  fuzz testing strategy for Python, Go, TypeScript, and Rust.
- Documentation: added ADR 0009 defining the standalone migration CLI
  design with sqlx embedded migrations and rollback support.
- Documentation: added ADR 0015 defining context-var session injection
  for the Python SDK, replacing explicit _session parameter threading.
- SDK: context-var session injection via ``run_with_session`` context
  manager, eliminating the need to thread ``_session`` through every
  tool call. Backward compatible with existing _session usage.
- SDK: structured logging at lifecycle points using the standard
  ``logging`` module under the ``undolog_sdk`` namespace.
- SDK: typed error hierarchy wrapping httpx exceptions as
  ``UndoLogError`` subclasses.
- SDK: default HTTP client is closed on session exit, preventing
  connection pool leaks in long-running services.
- SDK: ``test_compensation`` and ``test_saga`` APIs for testing
  compensation functions in CI without a running engine or database.
- SDK: live-stack integration test suite covering intercept, replay,
  approval, and compensation lifecycle (requires Docker stack).
- SDK: ``wrap_langgraph`` runs a compiled LangGraph graph inside an
  UndoLog session and surfaces pending approvals as graph state.
- SDK: ``wrap_crewai`` creates sessions, wraps tools, and records
  pending approvals for a crew in a single line.
- SDK: ``wrap_semantic_kernel`` registers instrumented plugin
  functions and runs each kernel invocation in an UndoLog session.
- SDK: ``wrap_llamaindex`` creates sessions, wraps tools, and records
  pending approvals in a single line.
- SDK: ``undolog dev`` local development server with SQLite storage,
  zero configuration, and full decorator lifecycle support.
- Documentation: added ADR 0010 defining the PostgreSQL optional
  dependency approach with SQLite for development.
- Engine: standalone migration CLI (``undolog-migrate up|down|status``)
  with idempotent application, hardcoded rollback SQL, advisory lock
  with timeout, and SHA-384 checksums matching sqlx's internal format.
- Engine: SQLite storage adapter for local development and testing.
  Uses sqlx with async connection pooling and WAL journal mode.
  Integrated into ``undolog-store`` behind a ``sqlite`` feature flag.
- Documentation: MySQL adapter assessment with feature comparison table;
  PostgreSQL high availability guide covering WAL streaming, read
  replicas, and connection pooling.
- Infra: Helm chart for Kubernetes deployment.
- Infra: OpenTelemetry tracing with OTLP export and Grafana dashboard.
- Infra: performance benchmark framework with baseline JSON schema,
  regression detection script, and CI validation on release tags.
- Infra: CI jobs run per stack behind one ``check`` status, gated by
  changed paths, with clearer check names and pinned build toolchains.
- Documentation: compatibility matrix and deprecation policy.
- Documentation: failure mode runbook mapping each error code to cause,
  detection, recovery, and prevention.
- Documentation: ADR 0011 and design for multi-region active-active
  architecture with Kafka event log and conflict resolution.
- Documentation: TLA+ specification for the effect/session state
  machine with model check results.
- Documentation: ADR 0012 defining effect log TTL and retention
  strategy with per-org configurable policies.
- Documentation: ADR 0013 defining dead-letter queue for permanently
  failed compensations with admin API.
- Documentation: ADR 0014 defining saga crash recovery testing
  approach with process management and CI integration.
- Documentation: added ADR 0016 defining the replay shape contract:
  Replay returns raw result, matching Execute behavior.
- Documentation: added ADR 0017 defining the SDK-side compensation
  test harness design.
- Engine: integration test proving crash recovery is not theoretical.
  Kills engine mid-compensation and verifies saga resumes on restart.
- Engine: per-org configurable effect TTL retention policy with
  unit and property tests for correctness guarantees.
- Engine: dead-letter table and CRUD operations for permanently
  failed compensations with retry and skip support.
- Engine: approval timeout processing with configurable interval,
  timeout duration, and auto-approve policy with audit events.
- Engine: automated partition management for effect log with
  creation, archival, and deletion lifecycle.
- Engine: HTTP admin API for dead-letter inspection, retry, and skip.
- Engine: in-memory session state cache with TTL and capacity eviction.
- Engine: chaos tests for crash, concurrency, and DB failure scenarios.
- Python SDK: compensation test harness for isolated testing without
  a running engine or database.
- Engine: circuit breaker and concurrency limiter for backpressure
  under extreme load with configurable thresholds.
- Documentation: engine saga operational runbook covering effect
  TTL, dead-letter queue, session cache, and rate limiting.
- TypeScript SDK: cross-language canonical JSON fuzz test suite with 10,000+
  generated fixtures, CI verification step, and a Python fixture generator.
- TypeScript SDK: 49 cross-language signature parity test vectors with a
  deterministic Python fixture generator covering unicode keys, float
  boundaries, nested structures, and realistic tool calls.
- Python SDK: ``__version__`` exposed via ``importlib.metadata``; async context
  manager on ``UndoLogClient``; ``py.typed`` PEP 561 marker.
- Python SDK: ``approve`` and ``reject`` methods on ``UndoLogClient`` for the
  approval lifecycle, and ``UndoLogSession`` exported from the top-level package.
- Python SDK: test coverage for ``UndoLogClient`` (intercept, commit, fail,
  approve, reject), ``UndoLogSession`` (context manager, step tracking), and
  ``ToolTier``/``CompensationDescriptor`` (properties, wire values).
- CI: added mypy type-checking step to the pipeline.
- Python SDK: PyPI Trusted Publishing release workflow; classifier bumped to
  Production/Stable.
- Engine: approval timeout processing with configurable interval, timeout
  duration, and auto-approve policy with audit events.
- Go proxy: HTTP hardening: configurable body/header caps (413 on oversized
  bodies), read-header and idle timeouts, fail-fast config on missing API keys
  or invalid upstream URLs, and constant-time API-key auth via SHA-256 digests.
- Go proxy: durable, ordered approval workflow backed by the engine database.
  Pending approvals are reconciled on startup and periodically, decisions use
  atomic compare-and-swap, the acting user is recorded in the audit trail,
  a failed post-approval execution calls ``fail``, and lists are newest-first
  with a ``?limit=`` bound (default 100, max 500).
- Go proxy: ``Commit`` and ``Fail`` engine RPC calls retry transient transport
  failures with bounded backoff (``Unavailable``, ``Aborted``,
  ``DeadlineExceeded``, ``Unknown``), so a momentary engine outage no longer
  502s an effect the engine records once the connection recovers. Intercept,
  Approve, and Reject are not retried. Attempts and base backoff are
  configurable (``UNDOLOG_PROXY_ENGINE_RETRY_MAX_ATTEMPTS``,
  ``UNDOLOG_PROXY_ENGINE_RETRY_BASE_MS``).
- Go proxy: the tool executor honors ``UNDOLOG_PROXY_REQUEST_TIMEOUT_SECS``, and
  a ``4xx`` or ``5xx`` upstream response carrying a ``ToolResult`` body returns
  ``success: false`` to the caller instead of a 502 ``tool_error``.
- Go proxy: a ``/metrics`` endpoint (Prometheus text format) exposes HTTP,
  engine RPC, SSE, approval, and executor metrics, and ``/health`` stops
  echoing configuration values.
- Go proxy: request IDs are forwarded to the engine as ``x-request-id`` gRPC
  metadata for cross-service log correlation.
- Go proxy: the engine gRPC connection is created lazily on the first RPC and
  reconnects on demand, so the proxy no longer exits when the engine is down at
  startup and recovers from engine restarts without a proxy restart. The compose
  proxy also gains ``restart: unless-stopped``.
- Go proxy: ``GET /events`` now streams real SSE frames to the dashboard. The
  middleware chain preserves ``http.Flusher`` (the endpoint previously returned
  ``streaming unsupported``), the stream write deadline is cleared so long-lived
  connections survive ``WriteTimeout``, response headers are flushed as soon as
  the stream opens, a failed stream write ends the connection instead of leaving
  it idle forever, the organisation id must come from the authenticated request
  (the ``?org_id=`` query fallback is removed), and subscriber channels are
  closed before graceful shutdown.
- Go proxy: ``writeJSON`` failures log through the injected logger and
  ``LogLevel`` accepts ``warn``/``error``; the stale proxy ``Dockerfile`` and
  dead code (``effect_executed`` event, ``store.NewID``, advisory-lock helper)
  are removed.
- Documentation: added ADR 0018 selecting how the proxy authenticates
  to the engine gRPC endpoint.
- Documentation: added ADR 0019 defining the proxy interceptor plugin
  chain, its ordering, and its configuration.
- Documentation: added ADR 0020 defining per-key rate limiting and
  engine backpressure for the proxy.
- Documentation: added ADR 0021 evaluating how to ship the proxy and
  the engine as one deployable unit.
- Engine: optional gRPC authentication via ``UNDOLOG_ENGINE_AUTH_TOKEN``;
  calls without the token are rejected with ``UNAUTHENTICATED``.
- Proxy: ``UNDOLOG_PROXY_ENGINE_AUTH_TOKEN`` is sent on every engine gRPC
  call, and the compose stack wires one token on both sides.
- Proxy: interceptor plugin chain with configurable order, request
  rejection, and a built-in header plugin.
- Proxy: per-API-key rate limit that answers 429 with Retry-After and
  counts rejections on /metrics.
- Proxy: engine bounded queue, concurrency limit, and circuit breaker
  answer 503 with Retry-After instead of overwhelming the connection pool.
- Proxy: optional ``undolog.toml`` config file, with environment
  variables overriding file values.
- Proxy: hot-reloads log level and rate limit from the config file
  without a restart; everything else still needs one.
- Proxy: in-process gRPC engine harness so proxy unit tests run with no
  Docker or PostgreSQL, plus a coverage gate for ``internal/proxy``.
- Proxy: concurrency regression tests for startup, configuration
  reload, and the first engine dial, each passing under ``-race``.
- Infra: one container image runs the proxy and the engine, selected by
  an override compose file; the split stack is unchanged.
- Proxy: ``/readyz`` reports engine reachability for orchestration probes,
  and reconnect metrics count recovery after engine restarts.
- Documentation: added the _session to run_with_session migration guide with
  before and after examples and context propagation pitfalls.
- Documentation: documented test_compensation and test_saga in the Python
  SDK reference, and audited the page against the shipped exports.
- Documentation: added the approval timeout variables, UNDOLOG_SQLITE_PATH,
  the OTEL variables, and the proxy /readyz endpoint to the configuration
  reference.
- Documentation: documented bearer token authentication and the dead letter
  list, retry, and skip RPCs in the engine gRPC reference.
- Documentation: added /readyz semantics, the /metrics surface, and the
  X-Request-Id echo behavior to the proxy REST reference.
- Documentation: added a plugin authoring guide covering the interceptor
  interface, ordering, failure policy, and a worked example.
- Documentation: added engine queue, concurrency cap, circuit breaker, and
  rate limit tuning guidance to the production guide.
- Documentation: added the SLO reference with intercept, commit,
  compensation, approval, and recovery targets, each backed by a benchmark
  and the p95 regression checker.
- Documentation: added the capacity planning guide covering engine pool
  sizing, replica scaling, retention and partition levers, and proxy
  admission tuning with a storage growth example.
- Documentation: added a top level examples README and a README for each
  framework support agent, modeled on the LangChain example.
- Documentation: added a dashboard README with run instructions and an
  explicit experimental status statement.
- Documentation: added the release notes template and a 0.1.0 draft built
  from the unreleased changelog with ADR and PR links.
- Documentation: added SECURITY.md with the vulnerability disclosure policy
  and supported versions, linked from the README security section.
- Documentation: added the maintainer release process: version bump map, tag
  to workflow mapping, changelog cut, post-release verification, and
  rollback notes.
- Documentation: added the publish readiness checklist covering links,
  clean-machine installs, command fidelity, registry pages, and the trust
  sweep.
- TypeScript SDK at ``sdks/undolog-ts/`` with full parity to the Python SDK:
  ``ToolTier`` enum, typed error hierarchy, BLAKE3 ``callSignature()``,
  ``UndoLogSession`` with ``AsyncLocalStorage`` context, ``UndoLogClient``
  (intercept/commit/fail/approve/reject), and ``wrapTool()``. Includes
  framework adapters (Vercel AI, LangChain, OpenAI Agents, Mastra, MCP server),
  a mock-server testing package, and 453 unit tests.
- TypeScript SDK renamed ``@undobase/undolog-sdk`` to ``@undolog/sdk``
  (requires ``@undolog`` scope ownership on npm); license corrected to
  Apache-2.0 (was MIT).
- TypeScript SDK helpers: ``claimStepIndex()``, ``getEffect()``,
  ``getSession()``, and the ``MissingSessionError`` class.
- Live-stack tooling: shared ``start-stack`` action, ``e2e.yml`` workflow,
  TypeScript ``test:integration`` script, and ``test_live_stack.py`` covering
  approval lifecycle, concurrent execution, LIFO compensation, and BLAKE3
  replay idempotency.
- Benchmark harness at ``infra/benchmarks/``: eight benchmarks (overhead,
  throughput, dedup, compensation chains, multi-tenant noise immunity, SSE
  delivery, approval workflow, longevity), a p95 regression checker
  (``compare_regression.py``), and nightly plus PR quick-check workflows.
- Python SDK: strict mypy typing, stateful mock-tool-server with
  idempotency-key dedup, cross-language BLAKE3 signature parity test, 19
  state-machine property tests, and network-error simulation tests.
- Multi-tenant demo (``multi_tenant_demo.py``), live SSE dashboard consumer
  (``sse_dashboard.py``), and a second-org seed migration with ``dev-key-2``.
- Approval workflow: session auto-creation, engine resume via gRPC
  ``ApproveResponse``, auto-execution of approved irreversible tools, and
  ``rows_affected()`` guards on every state transition.
- Example agents for LangChain, Vanilla, CrewAI, Semantic Kernel, and
  LlamaIndex sharing the ``example_tools`` registry, plus a stateful LangGraph
  agent with interrupt-based approval branching and approval, compensation,
  and replay demos.
- Initial release of UndoLog: effect-tracking and exactly-once rollback system
- Python SDK with ``@undolog_tool`` decorator for tier annotation
- Go MCP proxy for HTTP/gRPC translation
- Rust effect engine with PostgreSQL-backed state machine
- Saga orchestrator for multi-step compensation
- Three tier system: Safe, Compensable, Irreversible
- Human-in-the-loop approval for irreversible actions
- Deterministic call signature via BLAKE3 hashing
- Advisory locks for tool call deduplication
- Pre-registered compensation for crash safety
- Website and documentation at https://undolog.undobase.com

### Changed

- Chore: consolidated root structure by moving banner.png to assets/,
  merging benchmarks/ into infra/benchmarks/, and relocating .golangci.yml.
- Documentation: the quickstart now starts with undolog dev for a zero
  infrastructure first run; the durable compose setup moved to the
  installation guide.
- Documentation: extended the runbooks with the circuit breaker,
  concurrency limiter, session cache, approval timeout, and registry age
  detection signals, each with recovery and prevention steps.
- **Python SDK (breaking):** SAFE-tier tools no longer consume a step index,
  aligning Python behaviour with TypeScript.
- Python SDK: license metadata corrected from MIT to Apache-2.0 (matches repo
  root ``LICENSE`` and README).
- Python SDK: ``typing.Self`` import fixed for Python 3.10 via
  ``typing_extensions`` conditional dependency.
- Python SDK: ``commit``/``fail`` docstrings corrected (no-ops through proxy);
  ``InterceptResponse.effect_id`` docstring corrected (not present for
  AwaitingApproval); unknown proxy status raises ``ValueError``; ``fail``
  error chaining preserves the original tool exception.
- Documentation: sync proxy API, integration, and cross-reference docs to
  reflect shipped approval flow, SSE events, and advisory locking ownership.
- TypeScript SDK: publish via npm Trusted Publishing (OIDC) with no
  long-lived npm token; redundant publish build step removed.
- CI workflows: Node 20 bumped to 24 (Node 20 is deprecated on GitHub
  runners).
- TypeScript SDK: ``repository.url`` prefixed with ``git+`` (``npm pkg fix``)
  so ``npm publish`` emits no auto-correction warning.
- ``sdks/undolog-ts/scripts/release.sh``: header now notes the script creates
  the tag and prints the push command rather than pushing itself.
- Go proxy: ``golangci-lint`` (repo config) enforced and ``go test -race``
  enabled in CI.
- Documentation: rewrote the Python SDK README around run_with_session,
  the framework wrappers, error handling, and the testing helpers.
- Documentation: audited the TypeScript SDK README against the shipped
  exports and corrected the drift found.
- Documentation: documented the in-process gRPC engine harness, the proxy
  coverage gate, and the startup and concurrency test patterns.
- Documentation: documented the engine chaos and integration test tiers,
  the TEST_DATABASE_URL gating, and the feature-gated test split, and
  updated development setup for the local dev loop.
- Documentation: refreshed the root README with the TypeScript install, the
  two process architecture, the dev server, and a project status line; the
  guides index now lists the PostgreSQL HA guide.
- Documentation: the deployment guides now state that images are built from
  the repository clone, matching the absence of a published registry.
- Cross-language canonical JSON now follows ECMAScript ``JSON.stringify``
  number rules (RFC 8785) in the Rust, Python, and TypeScript SDKs and the Go
  proxy: ``-0.0`` becomes ``0``, fixed notation in ``[1e-6, 1e21)``, no leading
  zeros in exponents, non-finite values rejected. Byte-identical output verified
  across a 5023-double corpus, and the rules are documented in
  ``docs/reference/call-signature.md``.
- TypeScript SDK: mock server emulates the proxy MCP wire protocol
  (``POST /mcp/tool_call``) and ``canonicalJson`` serialises ``bigint``
  exactly.
- Proxy and engine state safety: approve/reject flows wrapped in one Postgres
  transaction; ``commit_effect()``/``fail_effect()`` use a single CTE query
  (closes a TOCTOU race); ``ON CONFLICT DO NOTHING`` dropped from effect
  inserts (advisory locks deduplicate); tier registry reads
  ``compensation_ref``/``irreversibility_reason`` from the DB; the approval
  handler applies ``requestTimeout``.
- Engine startup: waits for the tool-registry schema and populates the tier
  registry synchronously, with a retried initial refresh, so tools no longer
  silently default to SAFE tier during the first minute after boot.
- Example agents moved to per-framework directories; shared tools moved to
  ``example_tools``; agent functions wrapped with ``StructuredTool`` for
  session injection.
- ``scripts/`` removed from version control (local tooling only).

### Fixed

- SDK: ``wrap_langgraph`` echoes the position its run started from, so
  re-invoking with the returned state replays completed steps.
- Documentation: CrewAI and Semantic Kernel guides open sessions that
  reach the tools and replay approval retries from the journal start.
- Engine: ``UNDOLOG_REGISTRY_REFRESH_SECS`` below 5 seconds is rejected at
  startup, and the health payload reports registry age so staleness is visible.
- Documentation: replaced the fabricated graceful-shutdown log block in the
  production guide with the drain behavior the proxy and engine implement.
- Documentation: corrected the docker guide: malformed cells, stale
  defaults, the tool server port, and an undefined variable name.
- Documentation: noted that the SQLite engine health payload omits
  ``registry_age_secs`` because the binary starts no registry refresh loop.
- Documentation: aligned .env.example and the engine and proxy Dockerfile
  comments with the shipped variable set and defaults.
- Documentation: corrected the Python package version drift and included the
  Apache-2.0 license file in the published distribution.
- Documentation: included the Apache-2.0 license file in the npm package
  and verified the published metadata fields.
- SDK: Replay outcome now returns the tool's natural return type instead
  of the ``ToolResult`` envelope, matching Execute behavior.
- Examples: live-stack tests reset the SDK default client between tests,
  fixing ``Event loop is closed`` failures.
- Security: bumped ``fast-uri`` to 3.1.7 in the TypeScript SDK, fixing 5 High
  severity host confusion and SSRF vulnerabilities.
- Security: bumped ``ip-address`` to 10.7.0 in the TypeScript SDK, fixing 3
  SSRF and trust-boundary bypass vulnerabilities.
- Security: bumped ``hono`` to 4.13.5 in the TypeScript SDK, fixing ReDoS,
  data disclosure, header leak, and algorithmic complexity DoS.
- Security: bumped ``postcss`` to 8.5.27 in the TypeScript SDK, fixing
  arbitrary .map file read via attacker-controlled sourceMappingURL.
- Security: bumped ``nanoid`` to 3.3.18, fixing infinite loop when generator
  size is zero.
- Security: bumped ``js-yaml`` to 3.15.2, fixing quadratic CPU consumption
  in !!omap resolution.
- Security: bumped ``google.golang.org/grpc`` to v1.83.2 in the Go proxy,
  fixing heap memory exhaustion via HTTP/2 DATA frame fragmentation.
- Security: upgraded Go proxy API key hashing from SHA-256 to HMAC-SHA-256,
  satisfying CodeQL weak-crypto static analysis.
- TypeScript SDK: tests are type-checked in CI; ``sessionId`` validated on
  ``intercept()``; ``wrapTool`` compensates when ``commit()`` fails and logs
  when ``fail()`` fails; mutating requests no longer retry on network errors
  (preserves exactly-once); HTTP 403 maps to ``"forbidden"``; error messages
  sanitise credentials from URLs; ``UndoLogError`` works cross-realm; auth
  headers always win in merge order; ``buildUrl`` normalises a missing leading
  ``/``; all API paths aligned with the proxy (intercept/commit/fail/approve/
  reject) so live-stack tests no longer 404.
- Python SDK: ``canonicalJson`` now escapes dict keys and uses a custom
  string encoder matching TypeScript output, including surrogate pair
  encoding for supplementary characters (code points above U+FFFF).
- TypeScript SDK: ``canonicalJson`` escapes supplementary characters via
  surrogate pairs and sorts object keys by Unicode code point order.
- TypeScript SDK: HTTP 401 with token-expiry body now returns
  ``AuthenticationError`` with reason ``"expired"``; other 401 cases
  return ``"invalid"``.
- TypeScript SDK: added test coverage for POST/PUT network error
  non-retry and GET network error retry behavior.
- TypeScript SDK: added test coverage for ``getEffect`` and ``getSession``
  query methods including 404 error mapping.
- TypeScript SDK: added MCP server tests for safe tier bypass and
  multiple tool registration.
- TypeScript SDK: added test verifying ``approvalId`` is an extractable
  string field in MCP error responses.
- TypeScript SDK: concurrent ``intercept()`` calls with the same session
  now produce distinct step indices via a per-session mutex.
- TypeScript SDK: added missing error classes (``PermissionError``,
  ``ToolNotRegisteredError``, ``InvalidStateTransitionError``,
  ``ApprovalNotFoundError``, ``RateLimitError``, ``ServerError``).
- TypeScript SDK: auth headers are now applied last in the request
  merge order, preventing per-request headers from overriding the
  client-level ``X-Api-Key``.
- TypeScript SDK: ``safeJsonParse`` return type changed to ``unknown``
  for type soundness; added test for array JSON response.
- TypeScript SDK: documented Mastra context pass-through limitation
  in README.
- TypeScript SDK: LangChain example rewritten to demonstrate tool
  creation, invocation, and approval handling.
- TypeScript SDK: ``requireCurrentSession`` exported from the top-level
  package; added tests for export and error behavior.
- Rust engine: ``resolve_tier`` falls back to name-only lookup when
  ``tool_version`` is omitted; mock tool-server auto-creates escalated tickets.
- CI: removed ``|| true`` that was hiding example-test failures; added
  ``npm ci``, ``protobuf-compiler``, and ``ruff`` to the Python SDK dev
  dependencies.

### Security

- Security: upgraded Next.js and sharp across apps/www, resolving SSRF,
  DoS, cache confusion, and libvips image decoding defects.
- Security: updated MCP SDK and locked network dependencies in TypeScript SDK,
  resolving OAuth credential leaks, IP spoofing, and DoS vulnerabilities.
- Security: updated js-yaml, source-map-js, and postcss overrides in apps/www,
  mitigating parser ReDoS and CSS source-map traversal risks.
- Security: upgraded rustls and opentelemetry packages in Cargo dependencies,
  resolving TLS 1.3 handshake boundary and W3C Baggage memory allocation risks.
- Security: upgraded vitest and vitest-mocker in TypeScript SDK tooling,
  resolving mock redirect plugin path traversal vulnerabilities.
- Security: updated frontmatter loader in apps/www to use safe YAML parser,
  completely eliminating vulnerable sprintf-js and argparse dependencies.
- Dependency upgrades for disclosed vulnerabilities: grpc (CVE-2026-33186,
  xDS RBAC bypass, HTTP/2 Rapid Reset DoS), ``golang.org/x/net``
  (CVE-2025-22872, CVE-2025-22870), postcss (path traversal), js-yaml (DoS),
  next (SSRF/DoS), sharp (libvips CVEs), ``@hono/node-server`` (WebSocket DoS),
  esbuild, and ``@modelcontextprotocol/sdk`` (6 CVEs).
- Docs pipeline hardened: HTML sanitisation in heading extraction fixed and
  ``rehype-sanitize`` added; all CI jobs run with explicit least-privilege
  ``permissions``.
