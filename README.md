<div align="center">

  <img src="./assets/banner.png" alt="UndoLog"/>

  <p>
    <a href="https://undolog.undobase.com">Website</a>
    · <a href="https://undolog.undobase.com/docs">Docs</a>
    · <a href="https://github.com/UndoBase/UndoLog/issues">Issues</a>
  </p>
</div>

## UndoLog

Saga-style rollback and approval gates for AI agent tool calls.

AI agents send emails, create records, and move money. A typical agent loop treats those calls the same way it treats a read: there is no journal of what happened, no way back when a later step fails, and nothing that stops a destructive call before it runs.

UndoLog adds that layer. You mark each tool with a tier, and UndoLog handles the rest:

| Tier | What UndoLog does | Example |
|---|---|---|
| `SAFE` | Runs the call directly. No journal entry. | Search a knowledge base |
| `COMPENSABLE` | Journals the effect and registers its compensation before the call runs. Rolls it back if the session fails later. | Create a user, undone by `delete_user` |
| `IRREVERSIBLE` | Journals the effect and holds the call until a person approves it. | Send a payout |

Your tool functions stay plain functions. The SDKs wrap them; they do not patch the agent framework.

```python
@undolog_tool(
    tier=ToolTier.COMPENSABLE,
    compensation=CompensationDescriptor.new("delete_user", args={"soft": True}),
)
async def create_user(email: str, name: str) -> dict:
    ...

@undolog_tool(tier=ToolTier.IRREVERSIBLE)
async def process_payout(user_id: str, amount: float) -> dict:
    ...
```

### Why UndoLog

An agent onboarding a customer runs three tools: `create_user`, `assign_permissions`, and `send_welcome_email`. If the email step fails, the user and the permissions already exist, and nothing in a typical agent loop cleans them up.

UndoLog treats that run as one unit of work. Before each tool executes, its effect and its compensation are written to a durable journal. When a later step fails, the engine runs the registered compensations in reverse order: revoke the permissions, then delete the user. A step that cannot be undone, like a payout, waits for approval before it executes. Each call carries a signature of its arguments, so a retried step does not run twice. The [saga pattern explanation](docs/explanation/saga-pattern.md) covers ordering, crash recovery, and partial rollback.

### Framework support

| Language | Package | Integrations |
|---|---|---|
| Python | [`undolog-sdk`](https://pypi.org/project/undolog-sdk/) | LangGraph, CrewAI, LlamaIndex, Semantic Kernel, or any async function |
| TypeScript | [`@undolog/sdk`](https://www.npmjs.com/package/@undolog/sdk) | LangChain, Vercel AI SDK, Mastra, OpenAI tool calling, or any async function |

Runnable example agents for each Python integration live in [`examples/`](examples/).

### Architecture

UndoLog runs as two processes backed by PostgreSQL. The Go proxy receives MCP and HTTP tool calls and enforces rate limits, circuit breaking, and approval gates before anything executes. The Rust engine owns the effect journal, checks BLAKE3 idempotency signatures, and drives compensation sagas when a session fails. Compensations that keep failing move to a dead-letter queue, where an operator can retry or skip them. The proxy and engine talk over gRPC, optionally with TLS or mutual TLS.

## Get started

Install the SDK for your language:

```sh
# Python SDK (includes the undolog CLI)
pip install undolog-sdk

# TypeScript SDK
npm install @undolog/sdk
```

Run the local development server. It keeps its journal in SQLite and needs no other services:

```sh
undolog dev --irreversible "process_payout"
```

The local server journals effects and enforces approval gates. It is single-process and not meant for production. Compensation sagas run in the full engine, which the [installation guide](docs/getting-started/installation.md) sets up with Docker Compose.

Walk through the quickstart for [Python](docs/getting-started/quickstart.md) or [TypeScript](docs/getting-started/quickstart-typescript.md) to protect your first agent.

## Documentation

The [full docs](docs/) follow the Diátaxis framework: tutorials, how-to guides, reference documentation, and explanation of the safety model. Start with the [quickstart](docs/getting-started/quickstart.md), read the [safety model](docs/explanation/safety-model.md), or go straight to the [architecture decisions](docs/adr/).

## Project status

UndoLog is in active development with a 0.x release series. Breaking changes are documented in the [changelog](CHANGELOG.md), and production deployments should pin minor versions until 1.0.

| Area | Status |
|---|---|
| gRPC engine contract, effect journal schema, core SDK APIs | Stable |
| Plugin interfaces, proxy backpressure settings, framework wrappers | Evolving |
| Operator dashboard | In development, not part of a release yet |

## Contributing

Contributions are welcome. Read the [contributing guide](docs/contributing/CONTRIBUTING.md) to get started. Found a bug or have an idea? [Open an issue](https://github.com/UndoBase/UndoLog/issues).

## Security

If you discover a security vulnerability, email [security@undobase.com](mailto:security@undobase.com). For our vulnerability disclosure policy, response timeline, and supported versions, read [SECURITY.md](SECURITY.md).
