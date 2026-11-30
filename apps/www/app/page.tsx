import Link from "next/link";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import CodePanel from "@/components/CodePanel";
import LangTabs from "@/components/LangTabs";
import RollbackDiagram from "@/components/diagrams/RollbackDiagram";
import ArchitectureDiagram from "@/components/diagrams/ArchitectureDiagram";
import { getSdkVersions } from "@/lib/versions";

const TIERED_TOOLS = `
from undolog_sdk import (
    CompensationDescriptor,
    ToolTier,
    undolog_tool,
)

@undolog_tool(tier=ToolTier.SAFE)
async def search_knowledge_base(query: str) -> list[dict]:
    ...

@undolog_tool(
    tier=ToolTier.COMPENSABLE,
    compensation=CompensationDescriptor.new("delete_user"),
)
async def create_user(email: str, name: str) -> dict:
    ...

@undolog_tool(tier=ToolTier.IRREVERSIBLE)
async def process_payout(user_id: str, amount: float) -> dict:
    ...
`;

// Real output of the quickstart agent against `undolog dev`.
const QUICKSTART_RUN = `
$ python agent.py
>>> Searching knowledge base...
    Found 1 document(s)
>>> Creating user...
  [create_user] Created Alice <alice@example.com> -> usr_43955
    Created: {'user_id': 'usr_43955', 'email': 'alice@example.com', 'name': 'Alice'}
>>> Processing payout...
    ! Need approval: ed112b66-0513-4d12-92be-38e741a23c9d
    The session is suspended until resolved.
`;

// GET /approvals right after that run.
const PENDING_APPROVAL = `
{
  "id": "ed112b66-0513-4d12-92be-38e741a23c9d",
  "org_id": "org-acme",
  "session_id": "94048757-e997-4cac-ade5-183f9986c60e",
  "effect_id": "40d354b9-17cd-4ecf-b5fd-de473e565ab4",
  "tool_name": "process_payout",
  "args": { "user_id": "usr_43955", "amount": 49.99 },
  "status": "pending",
  "created_at": "2026-11-30T13:50:58.630104Z",
  "resolved_at": null
}
`;

const TIERED_TOOLS_TS = `
import { ToolTier, UndoLogClient, wrapTool } from "@undolog/sdk";

const client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

const searchKnowledgeBase = wrapTool(client, {
  name: "search_knowledge_base",
  tier: ToolTier.Safe,
  fn: async ({ query }: { query: string }) => search(query),
});

const createUser = wrapTool(client, {
  name: "create_user",
  tier: ToolTier.Compensable,
  compensation: { fnName: "delete_user" },
  fn: async ({ email, name }: { email: string; name: string }) => users.create(email, name),
});

const processPayout = wrapTool(client, {
  name: "process_payout",
  tier: ToolTier.Irreversible,
  fn: async ({ userId, amount }: { userId: string; amount: number }) => payouts.send(userId, amount),
});
`;

const INSTALL = `
pip install undolog-sdk
undolog dev --irreversible "process_payout"
`;

const INSTALL_TS = `
npm install @undolog/sdk
# local server (ships with the Python package)
pip install undolog-sdk
undolog dev --irreversible "process_payout"
`;

const PYTHON_INTEGRATIONS = [
  { name: "LangGraph", href: "/docs/guides/integrating-langgraph" },
  { name: "CrewAI", href: "/docs/guides/integrating-crewai" },
  { name: "LlamaIndex", href: "/docs/guides/integrating-llamaindex" },
  { name: "Semantic Kernel", href: "/docs/guides/integrating-semantic-kernel" },
];

const TS_GUIDE = "/docs/guides/integrating-typescript-frameworks";

const TS_INTEGRATIONS = [
  { name: "LangChain.js", href: `${TS_GUIDE}#langchainjs` },
  { name: "Vercel AI SDK", href: `${TS_GUIDE}#vercel-ai-sdk` },
  { name: "Mastra", href: `${TS_GUIDE}#mastra` },
  { name: "OpenAI function tools", href: `${TS_GUIDE}#openai-function-calling` },
];

export default function HomePage() {
  const versions = getSdkVersions();

  return (
    <>
      <Navbar />
      <main className="mk-main">
        {/* Hero */}
        <section className="mk-hero">
          <div className="mk-wrap mk-hero-grid">
            <div>
              <p className="mk-eyebrow">Open source · Apache-2.0</p>
              <h1 className="mk-h1"><span className="mk-accent">Undo</span> for AI agent actions.</h1>
              <p className="mk-lead" style={{ marginTop: 20 }}>
                UndoLog journals every tool call before it runs, rolls back completed steps when a later
                one fails, and holds irreversible actions until a person approves them.
              </p>
              <div className="mk-actions">
                <Link href="/docs/getting-started/quickstart" className="mk-btn mk-btn-primary">Quickstart</Link>
                <Link href="/product" className="mk-btn">How it works</Link>
              </div>
              <div className="mk-meta">
                <span>undolog-sdk {versions.python}</span>
                <span>@undolog/sdk {versions.typescript}</span>
              </div>
            </div>
            <LangTabs
              tabs={[
                { label: "Python", content: <CodePanel code={TIERED_TOOLS} lang="python" label="agent.py" /> },
                { label: "TypeScript", content: <CodePanel code={TIERED_TOOLS_TS} lang="typescript" label="agent.ts" /> },
              ]}
            />
          </div>
        </section>

        {/* Tiers */}
        <section className="mk-section">
          <div className="mk-wrap">
            <div className="mk-head">
              <div>
                <p className="mk-eyebrow">The model</p>
                <h2 className="mk-h2">Every tool declares how it can be undone.</h2>
              </div>
              <p className="mk-body">
                The tier is set once, where the tool is defined. Your function stays a plain async
                function; the SDK wraps it and does not patch your agent framework.
              </p>
            </div>
            <table className="mk-table">
              <thead>
                <tr>
                  <th scope="col">Tier</th>
                  <th scope="col">What UndoLog does</th>
                  <th scope="col">Typical tool</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><span className="mk-tier mk-tier-safe">SAFE</span></td>
                  <td>Runs the call directly. Nothing is journaled.</td>
                  <td>Search, read a record</td>
                </tr>
                <tr>
                  <td><span className="mk-tier mk-tier-compensable">COMPENSABLE</span></td>
                  <td>Journals the effect and registers its compensation before the call runs. Rolls it back if the session fails later.</td>
                  <td>Create a user, undone by <code>delete_user</code></td>
                </tr>
                <tr>
                  <td><span className="mk-tier mk-tier-irreversible">IRREVERSIBLE</span></td>
                  <td>Journals the effect and suspends the session until the call is approved or rejected.</td>
                  <td>Send a payout, delete data</td>
                </tr>
              </tbody>
            </table>
            <p className="mk-caption">
              <Link href="/docs/guides/annotating-tools" className="mk-link">Choosing a tier</Link>
            </p>
          </div>
        </section>

        {/* Approval gate */}
        <section className="mk-section">
          <div className="mk-wrap">
            <div className="mk-head">
              <div>
                <p className="mk-eyebrow">Approval gate</p>
                <h2 className="mk-h2">The payout waits. Everything before it is on record.</h2>
              </div>
              <p className="mk-body">
                This is the quickstart agent running against the local development server. The search
                runs, the user is created and journaled, and the payout stops with a pending approval
                that carries the exact arguments a reviewer will see.
              </p>
            </div>
            <div className="mk-grid-2">
              <CodePanel code={QUICKSTART_RUN} lang="text" label="terminal" />
              <CodePanel code={PENDING_APPROVAL} lang="json" label="GET /approvals" />
            </div>
            <p className="mk-caption">
              <code>POST /approvals/&#123;id&#125;/approve</code> runs the call and commits the result; <code>/reject</code> declines it.{" "}
              <Link href="/docs/guides/configuring-approval-gates" className="mk-link">Configuring approval gates</Link>
            </p>
          </div>
        </section>

        {/* Rollback */}
        <section className="mk-section">
          <div className="mk-wrap">
            <div className="mk-head">
              <div>
                <p className="mk-eyebrow">Rollback</p>
                <h2 className="mk-h2">When a step fails, completed steps are undone in reverse.</h2>
              </div>
              <div>
                <p className="mk-body">
                  Compensations are registered before each action executes, so a crash between the two
                  never leaves an action without a way back. On failure the engine pops the undo stack
                  last in, first out, because later steps usually depend on earlier ones.
                </p>
                <p className="mk-body">
                  A compensation that keeps failing moves to a dead-letter queue, where an operator can
                  retry or skip it.
                </p>
              </div>
            </div>
            <figure className="mk-figure">
              <RollbackDiagram />
            </figure>
            <p className="mk-caption">
              <Link href="/docs/explanation/saga-pattern" className="mk-link">Saga pattern: ordering, crash recovery, partial rollback</Link>
            </p>
          </div>
        </section>

        {/* Integrations */}
        <section className="mk-section">
          <div className="mk-wrap">
            <div className="mk-head">
              <div>
                <p className="mk-eyebrow">Integrations</p>
                <h2 className="mk-h2">Works with the agent framework you already use.</h2>
              </div>
              <p className="mk-body">
                Each integration wraps the framework&apos;s tools so tiers, journaling, and approvals apply
                without changing how you build the agent. Plain async functions work in both SDKs.
              </p>
            </div>
            <div className="mk-grid-2">
              <div>
                <p className="mk-list-title">Python · <code>undolog-sdk</code></p>
                <ul className="mk-list">
                  {PYTHON_INTEGRATIONS.map((item) => (
                    <li key={item.name}>
                      <Link href={item.href}>{item.name}</Link>
                      <span>guide</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="mk-list-title">TypeScript · <code>@undolog/sdk</code></p>
                <ul className="mk-list">
                  {TS_INTEGRATIONS.map((item) => (
                    <li key={item.name}>
                      <Link href={item.href}>{item.name}</Link>
                      <span>guide</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* Architecture */}
        <section className="mk-section">
          <div className="mk-wrap">
            <div className="mk-head">
              <div>
                <p className="mk-eyebrow">Architecture</p>
                <h2 className="mk-h2">Two small services and PostgreSQL.</h2>
              </div>
              <p className="mk-body">
                The Go proxy decides whether a call may run. The Rust engine owns the journal and the
                sagas. They share one contract, <code>proto/undolog.proto</code>, and can run over TLS
                or mutual TLS.
              </p>
            </div>
            <figure className="mk-figure">
              <ArchitectureDiagram />
            </figure>
            <p className="mk-caption">
              <Link href="/docs/guides/deploying-with-docker" className="mk-link">Deploying with Docker</Link>
            </p>
          </div>
        </section>

        {/* Get started */}
        <section className="mk-section">
          <div className="mk-wrap mk-grid-2" style={{ alignItems: "start" }}>
            <div>
              <p className="mk-eyebrow">Get started</p>
              <h2 className="mk-h2">Run it locally in minutes.</h2>
              <p className="mk-body">
                The development server keeps its journal in SQLite and needs no other services. It
                enforces approval gates; compensation sagas run in the full engine.
              </p>
              <div className="mk-actions">
                <Link href="/docs/getting-started/quickstart" className="mk-btn mk-btn-primary">Python quickstart</Link>
                <Link href="/docs/getting-started/quickstart-typescript" className="mk-btn">TypeScript quickstart</Link>
              </div>
              <p className="mk-caption">
                Running in production? <Link href="/docs/getting-started/installation" className="mk-link">Install the full stack</Link>
              </p>
            </div>
            <div>
              <LangTabs
                tabs={[
                  { label: "Python", content: <CodePanel code={INSTALL} lang="bash" label="terminal" copyable /> },
                  { label: "TypeScript", content: <CodePanel code={INSTALL_TS} lang="bash" label="terminal" copyable /> },
                ]}
              />
              <table className="mk-table" style={{ marginTop: 32 }}>
                <tbody>
                  <tr><td>Release series</td><td>0.x. Pin minor versions until 1.0.</td></tr>
                  <tr><td>Stable</td><td>Engine contract, journal schema, core SDK APIs</td></tr>
                  <tr><td>Evolving</td><td>Plugin interfaces, framework wrappers</td></tr>
                  <tr>
                    <td>Changes</td>
                    <td>
                      <a href="https://github.com/UndoBase/UndoLog/blob/main/CHANGELOG.md" className="mk-link" target="_blank" rel="noopener noreferrer">Changelog</a>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
