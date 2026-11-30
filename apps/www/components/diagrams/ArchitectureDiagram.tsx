/** ArchitectureDiagram: the proxy, the engine, and what each talks to. */

const MONO = "'Geist Mono', ui-monospace, monospace";
const SANS = "'Geist', system-ui, sans-serif";

function Node({
  x,
  y,
  w,
  h,
  title,
  lines,
  accent = false,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  lines: string[];
  accent?: boolean;
}) {
  return (
    <g>
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={8}
        fill="var(--bg-elevated)"
        stroke={accent ? "var(--purple-primary)" : "var(--border-overlay)"}
      />
      <text x={x + 16} y={y + 28} fill="var(--text-primary)" fontFamily={SANS} fontSize={15} fontWeight={500}>
        {title}
      </text>
      {lines.map((line, i) => (
        <text key={line} x={x + 16} y={y + 52 + i * 20} fill="var(--text-secondary)" fontFamily={MONO} fontSize={12}>
          {line}
        </text>
      ))}
    </g>
  );
}

function Edge({ x1, y1, x2, y2, label, lx, ly }: { x1: number; y1: number; x2: number; y2: number; label: string; lx: number; ly: number }) {
  return (
    <g>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--text-muted)" strokeWidth={1.5} markerEnd="url(#arch-arrow)" />
      <text x={lx} y={ly} fill="var(--text-muted)" fontFamily={MONO} fontSize={11} textAnchor="middle">
        {label}
      </text>
    </g>
  );
}

export default function ArchitectureDiagram() {
  return (
    <svg viewBox="0 0 960 360" role="img" aria-labelledby="arch-title arch-desc">
      <title id="arch-title">UndoLog architecture</title>
      <desc id="arch-desc">
        Agents call the Go proxy over HTTP or MCP. The proxy enforces rate limits and approval gates and talks to
        the Rust engine over gRPC. The engine keeps the effect journal in PostgreSQL and runs compensation sagas.
      </desc>
      <defs>
        <marker id="arch-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" fill="var(--text-muted)" />
        </marker>
      </defs>

      <Node x={10} y={30} w={260} h={124} title="Your agent" lines={["undolog-sdk (Python)", "@undolog/sdk (TypeScript)", "tools tagged by tier"]} />
      <Node x={350} y={30} w={260} h={124} title="Proxy (Go)" lines={["rate limits, circuit breaker", "approval gate, SSE events", "admin API, OpenTelemetry"]} accent />
      <Node x={690} y={30} w={260} h={124} title="Engine (Rust)" lines={["effect journal", "BLAKE3 idempotency keys", "compensation sagas, DLQ"]} accent />

      <Node x={350} y={236} w={260} h={96} title="Your tools" lines={["MCP or HTTP upstream", "forwarded after the checks"]} />
      <Node x={690} y={236} w={260} h={96} title="PostgreSQL" lines={["journal, undo stack", "approvals, dead letters"]} />

      <Edge x1={270} y1={92} x2={346} y2={92} label="HTTP / MCP" lx={308} ly={82} />
      <Edge x1={610} y1={92} x2={686} y2={92} label="gRPC" lx={648} ly={82} />
      <Edge x1={480} y1={154} x2={480} y2={232} label="forward" lx={516} ly={198} />
      <Edge x1={820} y1={154} x2={820} y2={232} label="SQL" lx={846} ly={198} />
    </svg>
  );
}
