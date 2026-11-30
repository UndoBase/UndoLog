---
title: "Integrating TypeScript agent frameworks"
description: "Protect Vercel AI SDK, LangChain.js, Mastra, and OpenAI function-calling tools with @undolog/sdk tiers, compensations, and approval gates."
section: "guides"
---
# Integrating TypeScript agent frameworks

This guide shows how to put UndoLog in front of the tools of four TypeScript
agent frameworks: the Vercel AI SDK, LangChain.js, Mastra, and OpenAI function
calling. Each example uses the same three tools:

| Tool | Tier | Behaviour |
|---|---|---|
| `lookup_order` | SAFE | Runs immediately, nothing is journaled |
| `create_ticket` | COMPENSABLE | Journaled with a `close_ticket` compensation before it runs |
| `issue_refund` | IRREVERSIBLE | Journaled and held until a person approves it |

The examples work with `@undolog/sdk` 0.1.1 and 0.1.3 or later. Each one was
compiled with `tsc --strict` and run against the local development server.
Avoid 0.1.2: importing it fails unless `@langchain/core` is installed.

## Prerequisites

- Node.js 18 or later and `@undolog/sdk` installed (`npm install @undolog/sdk`).
- A running UndoLog server. For local work, `undolog dev` from the Python
  package is enough; see the [TypeScript quickstart](../getting-started/quickstart-typescript.md).
- The framework package you use: `ai` 4.x, `@langchain/core` 0.3.x, Mastra, or
  `openai` 4.x.

## Group one agent run into one session

UndoLog rolls back and audits by session. Run each agent turn inside
`runWithSession` so every tool call it makes lands in the same session:

```typescript
import { UndoLogSession, runWithSession } from "@undolog/sdk";

const result = await runWithSession(new UndoLogSession({ metadata: { userId: "u_123" } }), () =>
  runMyAgent(input),
);
```

`runWithSession` carries the session through `AsyncLocalStorage`, so tools pick
it up without a session argument.

## Handle approvals

A call to an IRREVERSIBLE tool throws `AwaitingApprovalError` instead of running.
Its `approvalId`, `toolName`, and `args` identify the held call. Catch it at the
edge of your agent run, tell the user the action is waiting, and resolve it with
`POST /approvals/{id}/approve` or `/reject`. See
[Configuring approval gates](configuring-approval-gates.md).

---

## Vercel AI SDK

Keep defining tools with the AI SDK's `tool()`, and pass an UndoLog-wrapped
function as `execute`:

```typescript
import { tool } from "ai";
import { z } from "zod";
import { ToolTier, UndoLogClient, wrapTool } from "@undolog/sdk";

const client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

export const tools = {
  lookup_order: tool({
    description: "Look up an order by ID",
    parameters: z.object({ orderId: z.string() }),
    execute: wrapTool(client, {
      name: "lookup_order",
      tier: ToolTier.Safe,
      fn: async ({ orderId }: { orderId: string }) => ({ orderId, status: "delivered", total: 49.99 }),
    }),
  }),
  create_ticket: tool({
    description: "Open a support ticket for an order",
    parameters: z.object({ orderId: z.string(), reason: z.string() }),
    execute: wrapTool(client, {
      name: "create_ticket",
      tier: ToolTier.Compensable,
      compensation: { fnName: "close_ticket" },
      fn: async ({ orderId, reason }: { orderId: string; reason: string }) => ({ ticketId: "tkt_1042", orderId, reason }),
    }),
  }),
  issue_refund: tool({
    description: "Refund an order to the original payment method",
    parameters: z.object({ orderId: z.string(), amount: z.number() }),
    execute: wrapTool(client, {
      name: "issue_refund",
      tier: ToolTier.Irreversible,
      fn: async ({ orderId, amount }: { orderId: string; amount: number }) => ({ refunded: amount, orderId }),
    }),
  }),
};
```

Pass the tools to `generateText` or `streamText` as usual. The AI SDK wraps an
error thrown by a tool in `ToolExecutionError`, so check its `cause`:

```typescript
import { generateText, ToolExecutionError } from "ai";
import { openai } from "@ai-sdk/openai";
import { AwaitingApprovalError, UndoLogSession, runWithSession } from "@undolog/sdk";

try {
  const { text } = await runWithSession(new UndoLogSession(), () =>
    generateText({
      model: openai("gpt-4o"),
      tools,
      maxSteps: 5,
      prompt: "Order ord_77 arrived damaged. Refund it.",
    }),
  );
  console.log(text);
} catch (err) {
  if (ToolExecutionError.isInstance(err) && err.cause instanceof AwaitingApprovalError) {
    console.log(`${err.toolName} is waiting for approval ${err.cause.approvalId}`);
  } else {
    throw err;
  }
}
```

> The SDK also exports `undologTool` from `@undolog/sdk/vercel-ai-sdk`. In
> 0.1.1 its return type marks `parameters` as optional, so strict TypeScript
> rejects it in `generateText({ tools })`. Use `tool()` with `wrapTool` as
> shown until that is fixed.

---

## LangChain.js

`createUndologTool` builds a LangChain `DynamicStructuredTool` from a Zod schema,
so the result plugs into any LangChain agent or `bindTools` call:

```typescript
import { z } from "zod";
import { ToolTier, UndoLogClient } from "@undolog/sdk";
import { createUndologTool } from "@undolog/sdk/langchain";

const client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

const lookupOrder = createUndologTool(
  client,
  {
    name: "lookup_order",
    description: "Look up an order by ID",
    schema: z.object({ orderId: z.string() }),
    func: async ({ orderId }) => JSON.stringify({ orderId, status: "delivered" }),
  },
  { tier: ToolTier.Safe },
);

const createTicket = createUndologTool(
  client,
  {
    name: "create_ticket",
    description: "Open a support ticket for an order",
    schema: z.object({ orderId: z.string(), reason: z.string() }),
    func: async ({ orderId, reason }) => JSON.stringify({ ticketId: "tkt_1042", orderId, reason }),
  },
  { tier: ToolTier.Compensable, compensation: { fnName: "close_ticket" } },
);

const issueRefund = createUndologTool(
  client,
  {
    name: "issue_refund",
    description: "Refund an order to the original payment method",
    schema: z.object({ orderId: z.string(), amount: z.number() }),
    func: async ({ orderId, amount }) => JSON.stringify({ refunded: amount, orderId }),
  },
  { tier: ToolTier.Irreversible },
);

export const tools = [lookupOrder, createTicket, issueRefund];
```

A held call rejects `tool.invoke()` with `AwaitingApprovalError`.

---

## Mastra

`undologMastraTool` takes the same `id`, `description`, schemas, and `execute`
you would pass to Mastra's `createTool`, and returns a tool you can register on
an agent:

```typescript
import { ToolTier, UndoLogClient } from "@undolog/sdk";
import { undologMastraTool } from "@undolog/sdk/mastra";

const client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

export const lookupOrder = undologMastraTool(
  client,
  {
    id: "lookup_order",
    description: "Look up an order by ID",
    execute: async ({ orderId }: { orderId: string }) => ({ orderId, status: "delivered" }),
  },
  { toolName: "lookup_order", tier: ToolTier.Safe },
);

export const issueRefund = undologMastraTool(
  client,
  {
    id: "issue_refund",
    description: "Refund an order to the original payment method",
    execute: async ({ orderId, amount }: { orderId: string; amount: number }) => ({ refunded: amount, orderId }),
  },
  { toolName: "issue_refund", tier: ToolTier.Irreversible },
);
```

Mastra does not forward its execution context automatically. If a tool needs it,
pass it as the second argument to `execute`. A held call rejects with
`AwaitingApprovalError`.

---

## OpenAI function calling

`undologFunctionTool` wraps one function and keeps its JSON Schema, so you can
advertise it to the model and run the calls the model returns:

```typescript
import OpenAI from "openai";
import { ToolTier, UndoLogClient } from "@undolog/sdk";
import { undologFunctionTool } from "@undolog/sdk/openai";

const client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

const issueRefund = undologFunctionTool(
  client,
  {
    name: "issue_refund",
    description: "Refund an order to the original payment method",
    parameters: {
      type: "object",
      properties: { orderId: { type: "string" }, amount: { type: "number" } },
      required: ["orderId", "amount"],
    },
    execute: async ({ orderId, amount }: { orderId: string; amount: number }) => ({ refunded: amount, orderId }),
  },
  { toolName: "issue_refund", tier: ToolTier.Irreversible },
);

// Advertise the tool to the model in Chat Completions format.
export const toolsParam: OpenAI.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: issueRefund.name,
      description: issueRefund.description,
      parameters: issueRefund.parameters,
    },
  },
];

// Run a tool call the model returned.
export async function runToolCall(call: OpenAI.ChatCompletionMessageToolCall) {
  if (call.function.name !== issueRefund.name) throw new Error(`unknown tool ${call.function.name}`);
  return issueRefund.execute(JSON.parse(call.function.arguments));
}
```

---

## Known limitations in 0.1.1

- **Replays run the tool again.** When the engine recognizes a call that already
  committed, it returns the original effect, but `wrapTool` in 0.1.1 still calls
  your function before returning. The Python SDK returns the cached result
  instead. This is fixed in 0.1.2; until you upgrade, keep COMPENSABLE and IRREVERSIBLE tools idempotent on their side
  (for example, pass an idempotency key to the payment provider).
- **Whole-toolset wrappers are not released yet.** `wrapVercelAITools`,
  `wrapLangChainTools`, and `wrapMastraTools` exist on the main branch but are
  not in 0.1.1. Wrap tools one at a time as shown above.

## Related

- [TypeScript quickstart](../getting-started/quickstart-typescript.md)
- [TypeScript SDK reference](../reference/api/typescript-sdk.md)
- [Annotating tools](annotating-tools.md): choosing a tier for each tool
- [Writing compensations](writing-compensations.md)
