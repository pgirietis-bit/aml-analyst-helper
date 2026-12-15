"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { axisTicks, buildMoneyFlow, highlightForRow, shortDate, type FlowMark } from "../../lib/money-flow";
import type { Flag, Transaction } from "../../lib/types";
import { cn } from "../../lib/utils";

// Chart geometry. Text is always 11 px:
// the SVG is drawn at the width it is shown at, never scaled.
const H = 252;
const AXIS = 118;
const LEFT = 40;
const RIGHT = 30;
const MAX_STEM = 86;
const MIN_STEM = 6;
const LABEL_CHAR = 6.7; // Geist Mono 11 px advance, plus a little air
const AMOUNT = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Props = {
  transactions: Transaction[];
  flags: Flag[];
  /** Row selected in the table below; its mark and pass-through pair are highlighted. */
  selectedRow?: number | null;
  /** Clicking a mark selects its first row (the table is the keyboard route). */
  onSelectRow?: (row: number) => void;
  /** Draw the pass-through arcs in once. Pass true only on the first Overview after Analyze. */
  animate?: boolean;
  className?: string;
};

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(1080);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(320, Math.floor(entry.contentRect.width))));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * Money flow: a date axis with money in above and money out below, stems sized by amount,
 * arcs joining pass-through pairs, flagged payments marked by shape (▲ red, ● yellow), and
 * rejected or in-progress payments crossed out. Same-day payments are grouped with a count.
 */
export function MoneyFlow({ transactions, flags, selectedRow = null, onSelectRow, animate = false, className }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const layout = useMemo(() => buildMoneyFlow(transactions, flags), [transactions, flags]);
  // The wrapper is always rendered, so the width observer attaches on mount even when the data arrives later.
  if (!layout) return <div ref={ref} className={cn("w-full", className)} />;

  const W = width;
  const plot = W - LEFT - RIGHT;
  const x = (day: number) => LEFT + (day * plot) / layout.span;
  const stem = (m: FlowMark) => Math.max(MIN_STEM, (MAX_STEM * m.amount) / (layout.maxAmount[m.currency] || 1));
  const tipY = (m: FlowMark) => (m.direction === "IN" ? AXIS - stem(m) : AXIS + stem(m));
  const byKey = new Map(layout.marks.map((m) => [m.key, m]));
  const multiCurrency = layout.currencies.length > 1;

  // Every pass-through arc that contains the selected row is highlighted, with the marks at both ends.
  const hotKeys = highlightForRow(layout, selectedRow);
  const isHot = (m: FlowMark) => selectedRow != null && (m.rows.includes(selectedRow) || hotKeys.markKeys.has(m.key));

  // Amount labels: the selected mark first, then the largest, skipping any that would overlap a label on the same side.
  const placed: { side: "IN" | "OUT"; x0: number; x1: number }[] = [];
  const labels = new Map<string, { text: string; anchor: "start" | "end"; lx: number }>();
  const order = [...layout.marks].sort((a, b) => Number(isHot(b)) - Number(isHot(a)) || b.amount - a.amount);
  for (const m of order) {
    const text = AMOUNT.format(m.amount) + (multiCurrency ? ` ${m.currency}` : "");
    const w = text.length * LABEL_CHAR;
    const mx = x(m.day);
    const anchor: "start" | "end" = mx + 8 + w > W - 4 ? "end" : "start";
    const x0 = anchor === "start" ? mx + 6 : mx - 6 - w;
    const x1 = x0 + w;
    if (placed.some((p) => p.side === m.direction && p.x0 < x1 + 8 && x0 < p.x1 + 8)) continue;
    placed.push({ side: m.direction, x0, x1 });
    labels.set(m.key, { text, anchor, lx: anchor === "start" ? mx + 6 : mx - 6 });
  }

  const ticks = axisTicks(layout.span, plot);
  const inCount = layout.marks.filter((m) => m.direction === "IN").reduce((n, m) => n + m.count, 0);
  const outCount = layout.marks.filter((m) => m.direction === "OUT").reduce((n, m) => n + m.count, 0);
  const summary =
    `Money flow, ${shortDate(layout.start)} to ${shortDate(layout.end)}: ${inCount} payments in, ${outCount} out` +
    (layout.arcs.length ? `, ${layout.arcs.length} pass-through ${layout.arcs.length === 1 ? "pair" : "pairs"}.` : ".") +
    " The tables below list every payment.";

  return (
    <div ref={ref} className={cn("w-full", className)}>
      <svg role="img" aria-label={summary} width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block font-mono text-[11px]">
        {/* Axis and weekly ticks */}
        <line x1={LEFT} y1={AXIS} x2={W - RIGHT} y2={AXIS} className="stroke-input" />
        <text x={0} y={AXIS - 70} className="fill-muted-foreground font-sans">in</text>
        <text x={0} y={AXIS + 74} className="fill-muted-foreground font-sans">out</text>
        {ticks.map((d) => (
          <g key={d}>
            <line x1={x(d)} y1={AXIS} x2={x(d)} y2={AXIS + 5} className="stroke-input" />
            <text x={x(d)} y={H - 6} textAnchor="middle" className="fill-muted-foreground">
              {shortDate(new Date(layout.start.getTime() + d * 86_400_000))}
            </text>
          </g>
        ))}

        {/* Pass-through arcs, under the stems */}
        {layout.arcs.map((a) => {
          const from = byKey.get(a.fromKey)!;
          const to = byKey.get(a.toKey)!;
          const x1 = x(from.day);
          const x2 = x(to.day);
          const hot = hotKeys.arcKeys.has(a.key);
          return (
            <path
              key={a.key}
              d={`M${x1} ${tipY(from)} C ${x1 + 34} ${AXIS - 30}, ${x2 + 34} ${AXIS + 30}, ${x2} ${tipY(to)}`}
              pathLength={1}
              fill="none"
              strokeWidth={hot ? 2.5 : 1.2}
              className={cn(hot ? "stroke-link" : "stroke-muted-foreground", animate && "animate-arc-draw [stroke-dasharray:1]")}
            />
          );
        })}

        {layout.marks.map((m) => {
          const mx = x(m.day);
          const ty = tipY(m);
          const hot = isHot(m);
          const sw = hot ? 3.5 : 2;
          const tone = m.excluded
            ? "stroke-muted-foreground fill-muted-foreground"
            : m.severity === "red"
              ? "stroke-risk-high fill-risk-high"
              : m.severity === "yellow"
                ? "stroke-risk-medium fill-risk-medium"
                : "stroke-foreground fill-foreground";
          const label = labels.get(m.key);
          const out = m.direction === "OUT";
          return (
            <g key={m.key}>
              <line
                x1={mx}
                y1={AXIS}
                x2={mx}
                y2={ty}
                strokeWidth={sw}
                strokeDasharray={m.excluded ? "3 3" : undefined}
                className={out ? tone : "stroke-foreground"}
              />
              {!out && <rect x={mx - 5} y={ty - 10} width={10} height={10} strokeWidth={1.5} className="fill-card stroke-foreground" />}
              {out && m.excluded && (
                <path d={`M${mx - 4} ${ty + 4} l8 8 m0 -8 l-8 8`} strokeWidth={1.5} className="stroke-muted-foreground" />
              )}
              {out && !m.excluded && m.severity === "red" && <path d={`M${mx} ${ty + 2} l5 9 h-10 z`} className={tone} />}
              {out && !m.excluded && m.severity === "yellow" && <circle cx={mx} cy={ty + 6} r={4.5} className={tone} />}
              {out && !m.excluded && m.severity === null && <rect x={mx - 3} y={ty + 2} width={6} height={6} className={tone} />}
              {m.count > 1 && (
                <text x={mx} y={out ? ty + 26 : ty - 14} textAnchor="middle" className="fill-muted-foreground">
                  ×{m.count}
                </text>
              )}
              {label && (
                <text
                  x={label.lx}
                  y={out ? ty + 2 : ty - 1}
                  textAnchor={label.anchor}
                  className={m.excluded ? "fill-muted-foreground" : "fill-foreground"}
                >
                  {label.text}
                </text>
              )}
              {hot && <circle cx={mx} cy={AXIS} r={4} className="fill-link" />}
              {onSelectRow && (
                <rect
                  x={mx - 9}
                  y={AXIS - 92}
                  width={18}
                  height={184}
                  fill="transparent"
                  className="cursor-pointer"
                  onClick={() => onSelectRow(m.rows[0])}
                >
                  <title>{m.count > 1 ? `Rows ${m.rows.join(", ")}` : `Row ${m.rows[0]}`}</title>
                </rect>
              )}
            </g>
          );
        })}
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1.5 text-xs text-muted-foreground">
        <span>□ money in</span>
        <span className="text-risk-high">▲ red flag</span>
        <span className="text-risk-medium">● yellow flag</span>
        <span>× not in totals</span>
        <span className="text-link">⌒ pass-through pair</span>
        {onSelectRow && <span>Click a mark or a row to select it.</span>}
      </div>
    </div>
  );
}
