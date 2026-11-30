---
title: "TypeScript SDK Reference"
description: "**Package:** `@undolog/sdk` (npm). **Entry points:** `@undolog/sdk`, `@undolog/sdk/vercel-ai-sdk`, `@undolog/sdk/langchain`, `@undolog/sdk/mastra`, `@undolog/sdk/openai`, `@undolog/sdk/testing`, `@undolog/sdk/mcp`"
section: "reference"
---
# TypeScript SDK Reference

**Package:** `@undolog/sdk` (npm), versions 0.1.x  
**Runtime:** Node.js 18 or later. Ships ESM and CommonJS builds with type declarations.  
**Entry points:** `@undolog/sdk`, `@undolog/sdk/vercel-ai-sdk`, `@undolog/sdk/langchain`, `@undolog/sdk/mastra`, `@undolog/sdk/openai`, `@undolog/sdk/testing`, `@undolog/sdk/mcp`

This page documents the 0.1.x API and marks what 0.1.2 adds. For worked examples, see the
[TypeScript quickstart](../../getting-started/quickstart-typescript.md) and
[Integrating TypeScript agent frameworks](../../guides/integrating-typescript-frameworks.md).

---

## `UndoLogClient`

**Entry point:** `@undolog/sdk`

HTTP client for the UndoLog proxy, or for `undolog dev` locally. It sends tool
calls to `POST /mcp/tool_call` and reports their outcome.

### Constructor options (`UndoLogClientOptions`)

| Option | Type | Default | Description |
|---|---|---|---|
| `baseUrl` | `string` | required | Proxy URL, for example `http://localhost:8080`. |
| `apiKey` | `string` | none | API key sent with each request. |
| `timeout` | `number` | `30000` | Per-request timeout in milliseconds. |
| `maxRetries` | `number` | `3` | Retry attempts for retryable HTTP statuses. |
| `headers` | `Record<string, string>` | none | Extra headers sent with every request. |
| `httpClient` | `HttpClient` | built in | Custom transport, for example from `createHttpClient`. |

### Methods

| Method | Returns | Description |
|---|---|---|
| `intercept(params: InterceptParams)` | `Promise<EffectRecord>` | Registers a call before it runs. Throws `AwaitingApprovalError` for a held IRREVERSIBLE call. |
| `commit(effectId, options?)` | `Promise<EffectRecord>` | Marks an effect committed after the tool succeeds. From 0.1.2, `options.result` caches the tool's return value for replay and `options.sessionId` records the session. |
| `fail(effectId, errorMessage)` | `Promise<EffectRecord>` | Marks an effect failed after the tool throws. |
| `approve(approvalId)` | `Promise<EffectRecord>` | Approves a held call. |
| `reject(approvalId, reason?)` | `Promise<EffectRecord>` | Rejects a held call. |
| `getEffect(effectId)` | `Promise<EffectRecord>` | Reads one effect. |
| `getSession(sessionId)` | `Promise<SessionRecord>` | Reads one session. |

You rarely call `intercept`, `commit`, or `fail` yourself: `wrapTool` and the
framework integrations do it for you.

### `InterceptParams`

| Field | Type | Description |
|---|---|---|
| `toolName` | `string` | Logical tool name. |
| `args` | `Record<string, unknown>` | Call arguments. |
| `tier` | `ToolTier` | Tier of the tool. |
| `compensation` | `CompensationDescriptor` | Undo action, for COMPENSABLE tools. |
| `sessionId` | `string` | Explicit session. Defaults to the active session. |
| `stepIndex` | `number` | Explicit step. Defaults to the session's next step. |

### `EffectRecord`

| Field | Type |
|---|---|
| `effectId` | `string` |
| `sessionId` | `string` |
| `stepIndex` | `number` |
| `toolName` | `string` |
| `signature` | `string` |
| `status` | `"pending" \| "approved" \| "rejected" \| "committed" \| "failed"` |
| `tier` | `ToolTier` |
| `createdAt` | `string` (ISO 8601) |
| `cachedResult` | `unknown`. From 0.1.2, set on a replay to the result cached when the effect first committed. |

---

## `wrapTool`

**Entry point:** `@undolog/sdk`

```typescript
function wrapTool<TArgs extends Record<string, unknown>, TResult>(
  client: UndoLogClient,
  definition: ToolDefinition<TArgs, TResult>,
  options?: WrapToolOptions,
): (args: TArgs, context?: unknown) => Promise<TResult>;
```

Returns an async function with the same arguments as `fn`. The behavior depends
on the tier:

| Tier | What the wrapped function does |
|---|---|
| `Safe` | Calls `fn` directly. Nothing is sent to the server. |
| `Compensable` | Intercepts (journaling the compensation), calls `fn`, then commits. If `fn` throws, reports the failure and rethrows. |
| `Irreversible` | Intercepts. Throws `AwaitingApprovalError` while the call waits for approval. |

### `ToolDefinition`

| Field | Type | Description |
|---|---|---|
| `name` | `string` | Logical tool name, used in the journal and approvals. |
| `description` | `string` | Optional description. |
| `tier` | `ToolTier` | Required tier. |
| `fn` | `(args, context?) => TResult \| Promise<TResult>` | Your tool implementation. |
| `compensation` | `CompensationDescriptor` | Undo action for COMPENSABLE tools. |
| `sessionId` | `string` | Bind every call to this session. |
| `requireSession` | `boolean` | Throw `MissingSessionError` when no session is active. |

`WrapToolOptions` accepts `sessionId` and `requireSession` with the same meaning.

> **0.1.1 limitation:** when the engine reports that a call already committed (a
> replay), the wrapped function still calls `fn` again before returning. This is
> fixed in 0.1.2, which returns the cached output without calling `fn`, as the
> Python SDK does. Until you upgrade, keep COMPENSABLE and
> IRREVERSIBLE tools idempotent on their side.

---

## `ToolTier`

| Member | Value | Use for |
|---|---|---|
| `ToolTier.Safe` | `"safe"` | Reads and other calls with no side effects |
| `ToolTier.Compensable` | `"compensable"` | Side effects that a compensation can undo |
| `ToolTier.Irreversible` | `"irreversible"` | Side effects that cannot be undone |

Helpers: `isSafe(tier)`, `isCompensable(tier)`, `requiresApproval(tier)`.

## `CompensationDescriptor`

| Field | Type | Default | Description |
|---|---|---|---|
| `fnName` | `string` | required | Name of the registered compensation function. |
| `fnVersion` | `string` | `"1.0.0"` | Semver version of the compensation. |
| `args` | `Record<string, unknown>` | none | Arguments for the compensation. |
| `maxRetries` | `number` | `3` | Attempts before the compensation is dead-lettered. |
| `retryBackoffMs` | `number` | `1000` | Delay between attempts. |

---

## Sessions

**Entry point:** `@undolog/sdk`

### `UndoLogSession`

```typescript
new UndoLogSession(options?: { sessionId?: string; metadata?: Record<string, unknown>; stepIndex?: number })
```

| Member | Description |
|---|---|
| `sessionId` | Session ID. A random UUID unless you pass one. |
| `metadata` | Metadata recorded with the session. |
| `startTime` | Creation time in milliseconds. |
| `stepIndex` | Current step index. |
| `nextStep()` | Advances and returns the step index. |

### Context helpers

| Function | Description |
|---|---|
| `runWithSession(sessionOrOptions, fn)` | Runs `fn` with the session active, through `AsyncLocalStorage`. Returns what `fn` returns. |
| `getCurrentSession()` | The active session, or `undefined`. |
| `requireCurrentSession()` | The active session. Throws `MissingSessionError` when none is active. |

---

## Errors

**Entry point:** `@undolog/sdk`

Every SDK error extends `UndoLogError`, which carries a `code` (`string`) and a
`timestamp` (milliseconds).

| Error | When |
|---|---|
| `AwaitingApprovalError` | An IRREVERSIBLE call is held. Fields: `approvalId`, `toolName`, `args`. |
| `ApprovalNotFoundError` | An approval ID does not exist. |
| `MissingSessionError` | `requireSession` is set and no session is active. |
| `AuthenticationError`, `PermissionError` | The API key is missing, invalid, or not allowed. |
| `RateLimitError` | The proxy rate limit rejected the call. |
| `TimeoutError`, `ServerError` | The request timed out or the server failed. |
| `ValidationError`, `SerializationError` | The request or its arguments were invalid. |
| `NotFoundError` | An effect or session does not exist. |
| `ToolNotRegisteredError`, `ToolRegistrationError` | The server does not know the tool, or could not register it. |
| `CompensationError` | A compensation failed. |
| `EffectLogError`, `EffectLogConcurrencyError`, `InvalidStateTransitionError` | The journal rejected an operation. |
| `ConfigurationError` | The client is misconfigured. |

`ErrorCodes` lists the `code` values.

---

## Call signatures

| Function | Description |
|---|---|
| `canonicalJson(value)` | Deterministic JSON encoding used for signatures. |
| `callSignature(sessionId, stepIndex, toolName, args)` | The 64-character BLAKE3 idempotency key for a call. `sessionId` must be a UUID. The result matches the Python SDK's `call_signature` for the same inputs. |

---

## Framework integrations

| Entry point | Export | Builds |
|---|---|---|
| `@undolog/sdk/vercel-ai-sdk` | `undologTool(client, { description, parameters, execute }, { toolName, tier, compensation?, sessionId? })` | An AI SDK tool object |
| `@undolog/sdk/langchain` | `createUndologTool(client, { name, description, schema, func }, { tier, compensation?, sessionId? })` | A LangChain `DynamicStructuredTool` |
| `@undolog/sdk/mastra` | `undologMastraTool(client, { id, description, inputSchema?, outputSchema?, execute }, { toolName, tier, compensation?, sessionId?, requireSession? })` | A Mastra tool |
| `@undolog/sdk/openai` | `undologFunctionTool(client, { name, description?, parameters?, execute }, { toolName, tier, compensation? })` | `{ name, description, parameters, execute }` for function calling |

In 0.1.1, `undologTool`'s return type marks `parameters` as optional, which strict
TypeScript rejects in `generateText({ tools })`. Use the AI SDK's `tool()` with
`wrapTool` as the `execute` function instead; see the
[integrations guide](../../guides/integrating-typescript-frameworks.md#vercel-ai-sdk).

---

## Testing helpers

**Entry point:** `@undolog/sdk/testing`

| Export | Description |
|---|---|
| `mockServer(options?)` / `MockUndoLogServer` | In-memory server that mimics the proxy, for unit tests without a running server. |
| `createMockSession(options?)` | A session for tests. |
| `createMockEffect(overrides?)` | An `EffectRecord` with test defaults. |
| `assertCanonicalJsonParity(actual, expected)` | Checks canonical JSON against an expected encoding. |
| `assertSignatureParity(sessionId, stepIndex, toolName, args, expected)` | Checks a call signature against one computed elsewhere, such as by the Python SDK. |

## MCP server

**Entry point:** `@undolog/sdk/mcp`

| Export | Description |
|---|---|
| `createUndoLogMcpServer(client, registrations, options?)` | An MCP server whose tools run through UndoLog. |
| `connectStdio(server)` | Serves it over stdio. |

Requires the optional peer dependency `@modelcontextprotocol/sdk`. The
[SDK README](../../../sdks/undolog-ts/README.md#mcp-server) has a full example.
