import type { Metadata } from "next";
import Link from "next/link";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import CodePanel from "@/components/CodePanel";
import LangTabs from "@/components/LangTabs";
import RollbackDiagram from "@/components/diagrams/RollbackDiagram";

export const metadata: Metadata = {
  title: "How it works",
  description:
    "One agent session through UndoLog: tool tiers, interception, the effect journal, commit and fail, LIFO compensation, the dead-letter queue, and deduplicated retries.",
};

const STEP_TAG = `
@undolog_tool(
    tier=ToolTier.COMPENSABLE,
    compensation=CompensationDescriptor.new("revoke_permissions"),
)
async def assign_permissions(user_id: str, role: str) -> dict:
    return await authz.grant(user_id, role)
`;

const STEP_TAG_TS = `
const assignPermissions = wrapTool(client, {
  name: "assign_permissions",
  tier: ToolTier.Compensable,
  compensation: { fnName: "revoke_permissions" },
  fn: async ({ userId, role }: { userId: string; role: string }) => authz.grant(userId, role),
});
`;

const STEP_INTERCEPT = `
message ToolCall {
  string org_id = 1;
  string session_id = 2;
  string tool_id = 3;
  string tool_name = 4;
  string tool_version = 5;
  uint32 step_index = 6;
  bytes  args = 7;
  string signature = 8;  // BLAKE3 key
}

message InterceptResponse {
  oneof outcome {
    ExecuteOutcome execute = 1;  // run, then commit
    ReplayOutcome replay = 2;    // cached result
    AwaitingApprovalOutcome awaiting_approval = 3;
  }
}
`;

const STEP_FINISH = `
// The SDK reports the outcome of every executed call.
rpc Commit(CommitRequest) returns (CommitResponse);  // success + result
rpc Fail(FailRequest) returns (FailResponse);        // error message
`;

const STEP_DLQ = `
GET  /api/v1/admin/dead-letters?state=failed
POST /api/v1/admin/dead-letters/{id}/retry
POST /api/v1/admin/dead-letters/{id}/skip
`;

const STEP_REPLAY = `
message ReplayOutcome {
  string effect_id = 1;          // the original journal entry
  ToolResult cached_result = 2;  // returned without running the tool
}
`;

export default function ProductPage() {
  return (
    <>
      <Navbar />
      <main className="mk-main">
        <section className="mk-hero" style={{ paddingBottom: 48 }}>
          <div className="mk-wrap">
            <p className="mk-eyebrow">How it works</p>
            <h1 className="mk-h1" style={{ maxWidth: "18ch" }}>One agent session, step by step.</h1>
            <p className="mk-lead" style={{ marginTop: 20 }}>
              An agent onboards a customer with three tools: <code>create_user</code>,{" "}
              <code>assign_permissions</code>, and <code>send_welcome_email</code>. The email step fails.
              Here is what UndoLog does at each point, with the data shapes from the gRPC contract.
            </p>
          </div>
        </section>

        <section className="mk-wrap" style={{ paddingBottom: 96 }}>
          <ol className="mk-steps">
            <li className="mk-step">
              <div>
                <p className="mk-step-num" />
                <h3>Each tool declares a tier and its compensation</h3>
                <p className="mk-body">
                  <code>assign_permissions</code> is compensable, and its undo is{" "}
                  <code>revoke_permissions</code>. The function itself is unchanged; the Python decorator or
                  TypeScript <code>wrapTool</code> handles everything that follows.
                </p>
              </div>
              <LangTabs
                tabs={[
                  { label: "Python", content: <CodePanel code={STEP_TAG} lang="python" label="tools.py" /> },
                  { label: "TypeScript", content: <CodePanel code={STEP_TAG_TS} lang="typescript" label="tools.ts" /> },
                ]}
              />
            </li>

            <li className="mk-step">
              <div>
                <p className="mk-step-num" />
                <h3>Every call is intercepted before it runs</h3>
                <p className="mk-body">
                  The SDK sends the call to the proxy, which checks rate limits and forwards it to the
                  engine. The engine returns one of three decisions: execute it, replay a result it
                  already has, or wait for approval.
                </p>
              </div>
              <CodePanel code={STEP_INTERCEPT} lang="text" label="proto/undolog.proto" />
            </li>

            <li className="mk-step">
              <div>
                <p className="mk-step-num" />
                <h3>The compensation is journaled first</h3>
                <p className="mk-body">
                  For a compensable call, the effect and its compensation are written to the journal and
                  pushed onto the session&apos;s undo stack before the tool executes. If the process
                  crashes mid-call, the way back is already on disk.
                </p>
                <p className="mk-body">
                  <Link href="/docs/explanation/exactly-once-semantics" className="mk-link">Exactly-once semantics</Link>
                </p>
              </div>
              <div className="mk-code">
                <div className="mk-code-head"><span>undo stack for this session</span></div>
                <table className="mk-table" style={{ margin: 16, width: "calc(100% - 32px)" }}>
                  <thead>
                    <tr><th scope="col">Position</th><th scope="col">Effect</th><th scope="col">Compensation</th></tr>
                  </thead>
                  <tbody>
                    <tr><td>2</td><td><code>assign_permissions</code></td><td><code>revoke_permissions</code></td></tr>
                    <tr><td>1</td><td><code>create_user</code></td><td><code>delete_user</code></td></tr>
                  </tbody>
                </table>
              </div>
            </li>

            <li className="mk-step">
              <div>
                <p className="mk-step-num" />
                <h3>The outcome is committed or failed</h3>
                <p className="mk-body">
                  After the tool returns, the SDK commits the result to the journal. When it raises, the
                  SDK reports the failure. <code>send_welcome_email</code> times out, so its effect is
                  marked failed and the session fails with it.
                </p>
              </div>
              <CodePanel code={STEP_FINISH} lang="text" label="proto/undolog.proto" />
            </li>

            <li className="mk-step">
              <div>
                <p className="mk-step-num" />
                <h3>The engine rolls back, last in, first out</h3>
                <p className="mk-body">
                  The saga orchestrator pops the undo stack from the highest position down: permissions
                  are revoked before the user is deleted, because the identity provider would reject
                  deleting a user who still holds permissions.
                </p>
                <p className="mk-body">
                  <Link href="/docs/explanation/saga-pattern" className="mk-link">Saga pattern</Link>
                </p>
              </div>
              <figure className="mk-figure" style={{ padding: 20 }}>
                <RollbackDiagram />
              </figure>
            </li>

            <li className="mk-step">
              <div>
                <p className="mk-step-num" />
                <h3>A failing compensation goes to the dead-letter queue</h3>
                <p className="mk-body">
                  Compensations are retried. One that still fails is recorded with its arguments, error,
                  and retry count, and waits for an operator. Admin endpoints on the proxy list, retry,
                  or skip it, scoped to the organization.
                </p>
              </div>
              <CodePanel code={STEP_DLQ} lang="text" label="proxy admin API" />
            </li>

            <li className="mk-step">
              <div>
                <p className="mk-step-num" />
                <h3>Retries are recognized</h3>
                <p className="mk-body">
                  Each call carries a canonical BLAKE3 signature of its arguments. If the agent retries a
                  step that already committed, the engine returns the original effect and its cached
                  result. The Python and TypeScript SDKs compute the same signature for the same
                  arguments.
                </p>
                <p className="mk-body">
                  The Python SDK returns the cached result without running the tool again. The
                  TypeScript SDK does the same from 0.1.2; 0.1.1 still re-runs the
                  tool on a replay.{" "}
                  <Link href="/docs/guides/integrating-typescript-frameworks#known-limitations-in-011" className="mk-link">Known limitations</Link>
                </p>
              </div>
              <CodePanel code={STEP_REPLAY} lang="text" label="proto/undolog.proto" />
            </li>
          </ol>

          <div className="mk-actions" style={{ marginTop: 24 }}>
            <Link href="/docs/getting-started/quickstart" className="mk-btn mk-btn-primary">Try the quickstart</Link>
            <Link href="/docs/explanation/safety-model" className="mk-btn">Read the safety model</Link>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
