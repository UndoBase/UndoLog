---
title: "Quickstart (TypeScript): Protect your first AI agent"
description: "Build a TypeScript agent that searches a knowledge base, creates user accounts, and processes payouts with @undolog/sdk tool tiers and the local development server."
section: "getting-started"
---
# Quickstart (TypeScript): Protect your first AI agent

This is the TypeScript version of the [Quickstart](quickstart.md). You build an
agent that searches a knowledge base, creates user accounts, and processes
payouts, and you protect each operation with the right UndoLog tier.

**Time:** about 10 minutes.
**Requires:** Node.js 18 or later, and Python 3.10 or later for the local
development server.

## What you will build

| Tool | Tier | Behaviour |
|---|---|---|
| `search_knowledge_base` | SAFE | Runs immediately, nothing is journaled |
| `create_user` | COMPENSABLE | Journaled with a `delete_user` compensation before it runs |
| `process_payout` | IRREVERSIBLE | Journaled and held until a person approves it |

---

## 1. Install the SDK

Create a project, enable ES modules (the agent uses top-level `await`), and
install the SDK and a TypeScript runner:

```bash
mkdir undolog-ts-quickstart && cd undolog-ts-quickstart
npm init -y
npm pkg set type=module
npm install @undolog/sdk
npm install --save-dev tsx typescript
```

---

## 2. Start the local development server

The development server ships with the Python package. It keeps its journal in
SQLite and needs no other services. In a second terminal:

```bash
pip install undolog-sdk
undolog dev --irreversible "process_payout"
```

The server listens on `http://localhost:8080`. The `--irreversible` flag tells
it to hold `process_payout` for approval.

---

## 3. Create the agent

Save this as `agent.ts`:

```typescript
import {
  AwaitingApprovalError,
  ToolTier,
  UndoLogClient,
  UndoLogSession,
  runWithSession,
  wrapTool,
} from "@undolog/sdk";

const client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

// SAFE: runs immediately, nothing is journaled.
const searchKnowledgeBase = wrapTool(client, {
  name: "search_knowledge_base",
  tier: ToolTier.Safe,
  fn: async ({ query }: { query: string }) => [{ title: `Refund policy (${query})` }],
});

// COMPENSABLE: journaled with a delete_user compensation before it runs.
const createUser = wrapTool(client, {
  name: "create_user",
  tier: ToolTier.Compensable,
  compensation: { fnName: "delete_user" },
  fn: async ({ email, name }: { email: string; name: string }) => {
    const userId = `usr_${Math.floor(Math.random() * 90000) + 10000}`;
    console.log(`  [create_user] Created ${name} <${email}> -> ${userId}`);
    return { userId, email, name };
  },
});

// IRREVERSIBLE: held until a person approves it.
const processPayout = wrapTool(client, {
  name: "process_payout",
  tier: ToolTier.Irreversible,
  fn: async ({ userId, amount }: { userId: string; amount: number }) => ({ paid: amount, userId }),
});

await runWithSession(new UndoLogSession(), async () => {
  console.log(">>> Searching knowledge base...");
  const docs = await searchKnowledgeBase({ query: "refunds" });
  console.log(`    Found ${docs.length} document(s)`);

  console.log(">>> Creating user...");
  const user = await createUser({ email: "alice@example.com", name: "Alice" });

  console.log(">>> Processing payout...");
  try {
    await processPayout({ userId: user.userId, amount: 49.99 });
  } catch (err) {
    if (!(err instanceof AwaitingApprovalError)) throw err;
    console.log(`    ! Need approval: ${err.approvalId}`);
    console.log("    The session is suspended until resolved.");
  }
});
```

`runWithSession` attaches every wrapped call inside the callback to one
session through `AsyncLocalStorage`, so the tools do not need a session
argument.

---

## 4. Run the agent

```bash
npx tsx agent.ts
```

Output (IDs differ on each run):

```text
>>> Searching knowledge base...
    Found 1 document(s)
>>> Creating user...
  [create_user] Created Alice <alice@example.com> -> usr_24812
>>> Processing payout...
    ! Need approval: 607684c6-5073-4468-bfd6-38aaa5f74d47
    The session is suspended until resolved.
```

The search ran without touching the journal, the user was created and
journaled with its compensation, and the payout did not run.

---

## 5. Inspect and approve the request

List pending approvals:

```bash
curl http://localhost:8080/approvals
```

```json
[
  {
    "id": "607684c6-5073-4468-bfd6-38aaa5f74d47",
    "org_id": "local",
    "tool_name": "process_payout",
    "args": { "userId": "usr_24812", "amount": 49.99 },
    "status": "pending",
    "resolved_at": null
  }
]
```

Approve it:

```bash
curl -X POST http://localhost:8080/approvals/607684c6-5073-4468-bfd6-38aaa5f74d47/approve
```

```json
{
  "status": "approved",
  "approval_id": "607684c6-5073-4468-bfd6-38aaa5f74d47",
  "execution": "committed",
  "result": {
    "success": true,
    "output": { "mock": true, "tool_name": "process_payout", "args": { "userId": "usr_24812", "amount": 49.99 } }
  }
}
```

The local server cannot call your function, because it lives in the agent's
process, so it journals a result marked `"mock": true`. Behind the full proxy,
an approval forwards the call to your tool server and commits its real
result. See [Configuring approval gates](../guides/configuring-approval-gates.md).

---

## Next steps

- [Integrating TypeScript frameworks](../guides/integrating-typescript-frameworks.md):
  the Vercel AI SDK, LangChain.js, Mastra, and OpenAI function calling.
- [TypeScript SDK reference](../reference/api/typescript-sdk.md): every export in
  `@undolog/sdk`.
- [Core Concepts](concepts.md): tiers, sessions, and the effect journal.
- [Annotating tools](../guides/annotating-tools.md): choosing a tier for each tool.
