---
title: "Exactly-Once Semantics"
description: "How UndoLog keeps retries safe: call signatures, cached results, and deduplication of repeated tool calls."
section: "explanation"
---
# Exactly-Once Semantics

## The Problem

A financial agent initiates a `transfer_funds` call. The upstream banking
API returns a timeout after 30 seconds. The framework's built-in retry
logic fires a second call with the same parameters. Both calls reach the
banking API. The account is debited twice.

This scenario is not hypothetical. Every major agent framework implements
retry at some level:
- **LangGraph** retries on node failure with configurable `retry_policy`
- **CrewAI** retries tool calls on `ToolUsageError` with exponential backoff
- **OpenAI Agents SDK** retries on network-level failures at the HTTP
  transport layer
- **Kubernetes** restarts crashed pods, which replay the workflow from the
  last saved state

Without exactly-once semantics, the same logical tool call produces
multiple physical executions. The system is at the mercy of the
upstream service's idempotency: and most APIs are not idempotent.

## The Naive Approach

The standard solution is an idempotency key attached to each API request.
Most agent frameworks generate a random UUID per call and send it as an
`Idempotency-Key` header. The upstream service deduplicates based on the
key.

This fails for two reasons. First, the key is generated at the framework
level, not derived from the call's content. A retry that changes a
parameter (e.g., a timestamp auto-injected by middleware) produces the
same key as the original: but the service receives different payloads.
The idempotency contract is violated. Second, the key is meaningless to
other components in the system. The effect log, the undo stack, and the
approval workflow cannot correlate retries to original calls because they
see different identifiers.

A different approach: database-level unique constraints on a hash of the
call: solves the correlation problem but introduces a race: two
concurrent proxy instances can both attempt to insert the same call
signature simultaneously. One insert fails with a unique violation, and
the caller must handle the error and retry. Under high concurrency, this
creates write-contention cascades.

## The UndoLog Approach: Two-Layer Idempotency

UndoLog provides exactly-once semantics through a deterministic call
signature enforced at two independent layers: an advisory lock for
concurrency control and a database unique constraint as the safety net.

### Layer 1: BLAKE3 Call Signature

Every intercepted tool call produces a deterministic 64-character hex
signature:

```
signature = BLAKE3(
    session_id (16 bytes, fixed) ||
    step_index (4 bytes, little-endian) ||
    tool_name_len (4 bytes, LE) || tool_name (N bytes, UTF-8) ||
    canonical_args_len (4 bytes, LE) || canonical_args (M bytes, UTF-8)
)
```

The inputs are carefully chosen. `session_id` scopes the signature to one
workflow run. `step_index` identifies the logical position within that
run. `tool_name` identifies the operation. `canonical_args` captures the
exact parameters.

The canonical JSON encoding is critical. `serde_json` (Rust) and
`json.dumps` (Python) serialize object keys in insertion order, which
varies across languages and runtime versions. `{"a":1,"b":2}` and
`{"b":2,"a":1}` are semantically identical but produce different byte
sequences. The `canonical_json` function recursively sorts all object
keys by name before serializing, guaranteeing that two structurally
equivalent JSON documents produce identical output.

The length-prefixed encoding prevents boundary attacks: cases where `("a", "bc")` and `("ab", "c")` could produce the same concatenated byte
sequence without explicit delimiters.

Cross-language determinism is a hard requirement. The Rust implementation
in `undolog-types/src/effect.rs:27-59` and the Python implementation in
`undolog_sdk/signature.py:45-109` must produce byte-for-byte identical
output for the same inputs. Both use the `blake3` crate/library with the
same input layout. The Go proxy computes its own canonical JSON for
signing (`internal/proxy/signature.go`) but delegates the final
deduplication to the Rust engine via gRPC.

### Layer 2: Advisory Lock (FNV-1a + pg_try_advisory_xact_lock)

Before inserting into the effect log, the engine acquires a PostgreSQL
advisory lock keyed on the call signature:

```
lock_key = FNV-1a-64(call_signature)  -- 64-bit non-cryptographic hash
acquired = pg_try_advisory_xact_lock(lock_key)
```

The advisory lock is transaction-scoped: it is automatically released
when the surrounding transaction commits or rolls back. The engine runs
the lock, the lookup of the signature, and every write for the new effect
in that one transaction. Two engines that receive the same call at the
same moment therefore cannot both find the signature missing and both
insert it.

The lock key derivation uses FNV-1a, not BLAKE3, because advisory locks
require a 64-bit integer key and FNV-1a is fast (no cryptographic
overhead for a non-security use case). Advisory locking is implemented
entirely in the Rust engine, in `EffectStore::try_advisory_lock`
(`crates/undolog-store/src/effect_store.rs`).

If another transaction holds the lock, the engine still looks for the
signature, because the holder may have committed in the meantime. If the
signature is not there yet, the engine ends its transaction, waits
`retry_ms` (default: 100ms), and tries again. After `max_attempts`
(default: 3) it returns `AdvisoryLockTimeout`, which the proxy answers
with `503` and `Retry-After`. Under normal operation, the lock is
acquired on the first attempt.

SQLite has no advisory locks. The engine uses a single SQLite connection,
so one transaction runs at a time and no lock is needed.

### Layer 3: Lookup and Insert in One Transaction

With the lock held, the engine looks up the signature:

- **Not found:** this is a new call. The engine inserts the effect. For a
  Compensable tool it also pushes the undo entry and marks the effect as
  executing. For an Irreversible tool it also creates the approval request
  and suspends the session. Then it commits. If any of these writes fails,
  all of them roll back, so no effect exists without its undo entry or its
  approval request.
- **Found:** this is a duplicate, and the engine answers it by the state of
  the recorded effect. A committed effect returns `Replay` with the cached
  `result_snapshot`, and the proxy returns that result without executing
  the tool. The effect state does not change and the `replay_count` counter
  increments. An effect that is still executing returns `EffectInProgress`.
  [Effect states](../reference/effect-states.md) lists every answer.

A unique index on `call_signature` in each monthly partition of
`undolog_effect_log` is the last-resort safety net. It rejects a second
insert by a writer that bypasses the engine's lock. PostgreSQL cannot
enforce the constraint across partitions, so the lookup, which searches
all of them, is what recognizes a retry from an earlier month.

## The Intercept Flow (Complete)

```
Tool call arrives at proxy
  ↓
Proxy normalizes args → canonical JSON
  ↓
Proxy sends ToolCall to Rust engine via gRPC
  ↓
Engine computes BLAKE3 signature
  ↓
BEGIN; pg_try_advisory_xact_lock(FNV-1a(signature))
  ↓
SELECT effect by call_signature
  ↙              ↓                    ↘
not found,      not found,            found
lock held       lock not held           ↓
  ↓              ↓                    ROLLBACK
INSERT effect   ROLLBACK, wait,       answer by effect state:
and undo entry  retry (× 3 →          Replay, EffectInProgress,
or approval     AdvisoryLockTimeout)  AwaitingApproval, ...
  ↓
COMMIT
  ↓
Execute or AwaitingApproval
```

## Trade-offs

**Canonical JSON is strict.** Two JSON objects that differ only in key
ordering produce different signatures. This is intentional: the system
treats structurally different arguments as different calls. If a tool
adds a default parameter that a client does not send, those are two
different signatures. Teams must standardize argument formatting at the
client level.

**BLAKE3 vs. FNV-1a.** The call signature uses BLAKE3 (cryptographic,
256-bit, no collisions for this use case). The advisory lock key uses
FNV-1a (non-cryptographic, 64-bit, collision-prone at scale). FNV-1a
collisions are possible with >10,000 concurrent signatures. A collision
causes two different tool calls to contend for the same lock, not a
correctness issue, but a performance one. The unique constraint catches
any collision-induced race.

**Advisory lock overhead.** Each intercept acquires a PostgreSQL advisory
lock. Under extreme concurrency (>1000 requests/second per signature),
the lock manager becomes a bottleneck. This is acceptable because tool
calls are not web requests: an agent session makes sequential calls.

## Alternatives Considered

**Framework-level idempotency keys (standard approach).** Generated at the
framework layer, not derived from call content. Cannot correlate retries
across components. Rejected because it solves transport-level but not
application-level deduplication.

**Application-level deduplication.** The tool server stores a map of
seen call signatures and returns cached results. Requires changes to
every tool implementation. Rejected because it violates the separation
of concerns: the tool should not need to know about idempotency.

**Optimistic insert without advisory lock.** Rely on the UNIQUE constraint
alone. Works correctly but produces PostgreSQL serialization errors under
concurrent inserts. The advisory lock reduces contention by preventing
most conflicts before the INSERT.

## Further Reading

- [Safety Model](./safety-model.md): how tiers interact with replay
- [Saga Pattern](./saga-pattern.md): replay of undo stack entries on
  process restart
- Code: `crates/undolog-types/src/effect.rs:27-59`. CallSignature
  computation
- Code: `crates/undolog-store/src/effect_store.rs:52-81`: advisory lock
  acquisition (Rust engine)
- Code: `sdks/undolog-py/undolog_sdk/signature.py:45-109`. Python
  call_signature implementation
- Schema: `migrations/0001_initial.sql:344-350`. UNIQUE constraint on
  call_signature
