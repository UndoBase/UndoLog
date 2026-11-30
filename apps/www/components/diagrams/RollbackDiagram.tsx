/**
 * RollbackDiagram: the onboarding saga from the saga pattern explanation.
 * The third tool fails, and the engine compensates in reverse order.
 */

const MONO = "'Geist Mono', ui-monospace, monospace";
const SANS = "'Geist', system-ui, sans-serif";

const BOX_W = 260;
const BOX_H = 72;
const XS = [20, 350, 680];
const FORWARD_Y = 48;
const COMP_Y = 220;

function Box({
  x,
  y,
  title,
  note,
  noteColor,
  stroke = "var(--border-overlay)",
}: {
  x: number;
  y: number;
  title: string;
  note: string;
  noteColor: string;
  stroke?: string;
}) {
  return (
    <g>
      <rect x={x} y={y} width={BOX_W} height={BOX_H} rx={8} fill="var(--bg-elevated)" stroke={stroke} />
      <text x={x + 16} y={y + 30} fill="var(--text-primary)" fontFamily={MONO} fontSize={15}>
        {title}
      </text>
      <text x={x + 16} y={y + 54} fill={noteColor} fontFamily={MONO} fontSize={12}>
        {note}
      </text>
    </g>
  );
}

export default function RollbackDiagram() {
  const mid = FORWARD_Y + BOX_H / 2;
  const compMid = COMP_Y + BOX_H / 2;
  return (
    <svg viewBox="0 0 960 330" role="img" aria-labelledby="rollback-title rollback-desc">
      <title id="rollback-title">Compensation runs in reverse order</title>
      <desc id="rollback-desc">
        create_user and assign_permissions succeed, send_welcome_email fails, then the engine runs
        revoke_permissions followed by delete_user.
      </desc>
      <defs>
        <marker id="rb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" fill="var(--text-muted)" />
        </marker>
        <marker id="rb-arrow-amber" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" fill="var(--compensable-amber)" />
        </marker>
      </defs>

      <text x={20} y={28} fill="var(--text-muted)" fontFamily={SANS} fontSize={13}>Forward: each effect and its compensation are journaled before the tool runs</text>

      <Box x={XS[0]} y={FORWARD_Y} title="create_user" note="committed" noteColor="var(--safe-green)" />
      <Box x={XS[1]} y={FORWARD_Y} title="assign_permissions" note="committed" noteColor="var(--safe-green)" />
      <Box x={XS[2]} y={FORWARD_Y} title="send_welcome_email" note="failed: SMTP timeout" noteColor="var(--irreversible-coral)" stroke="var(--irreversible-coral)" />

      <line x1={XS[0] + BOX_W} y1={mid} x2={XS[1] - 4} y2={mid} stroke="var(--text-muted)" strokeWidth={1.5} markerEnd="url(#rb-arrow)" />
      <line x1={XS[1] + BOX_W} y1={mid} x2={XS[2] - 4} y2={mid} stroke="var(--text-muted)" strokeWidth={1.5} markerEnd="url(#rb-arrow)" />

      <text x={20} y={COMP_Y - 20} fill="var(--text-muted)" fontFamily={SANS} fontSize={13}>Rollback: the engine pops the undo stack, last registered first</text>

      <Box x={XS[1]} y={COMP_Y} title="revoke_permissions" note="1st compensation" noteColor="var(--compensable-amber)" />
      <Box x={XS[0]} y={COMP_Y} title="delete_user" note="2nd compensation" noteColor="var(--compensable-amber)" />

      <path
        d={`M ${XS[2] + BOX_W / 2} ${FORWARD_Y + BOX_H} V ${compMid} H ${XS[1] + BOX_W + 4}`}
        fill="none"
        stroke="var(--compensable-amber)"
        strokeWidth={1.5}
        markerEnd="url(#rb-arrow-amber)"
      />
      <line x1={XS[1]} y1={compMid} x2={XS[0] + BOX_W + 4} y2={compMid} stroke="var(--compensable-amber)" strokeWidth={1.5} markerEnd="url(#rb-arrow-amber)" />
    </svg>
  );
}
