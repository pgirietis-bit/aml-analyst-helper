import { flagLabel } from "@/lib/flags";
import type { Flag, OverallRisk, Severity } from "@/lib/types";
import { cn } from "@/lib/utils";

const TONE: Record<Severity, string> = {
  red: "bg-risk-high-soft text-risk-high",
  yellow: "bg-risk-medium-soft text-risk-medium",
};
const SHAPE: Record<Severity, string> = { red: "▲", yellow: "●" };

const chip = "inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] px-[7px] py-px text-xs font-medium leading-[18px]";

/**
 * One flag: shape + label, never colour alone. The label is the code's own (flagLabel), word for word.
 * `count` adds "×2" for grouped flags (counterparty table).
 */
export function FlagChip({ flag, count, className }: { flag: Pick<Flag, "id" | "severity">; count?: number; className?: string }) {
  return (
    <span className={cn(chip, TONE[flag.severity], className)}>
      <span aria-hidden="true">{SHAPE[flag.severity]}</span>
      {flagLabel(flag)}
      {count && count > 1 ? ` ×${count}` : null}
    </span>
  );
}

/** A row's flags, highest severity first, wrapping onto a second line rather than truncating. */
export function FlagChips({ flags }: { flags: Pick<Flag, "id" | "severity">[] }) {
  const sorted = [...flags].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "red" ? -1 : 1));
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      {sorted.map((f, i) => (
        <FlagChip key={`${f.id}-${f.severity}-${i}`} flag={f} />
      ))}
    </span>
  );
}

/**
 * Overall risk, shown once, in the case header. "Incomplete" replaces Low when some data could not be checked.
 * High and Medium are chips; Low and Incomplete are plain text with their shape.
 */
export function RiskBadge({ risk }: { risk: OverallRisk | "Incomplete" }) {
  if (risk === "High") return <span className={cn(chip, TONE.red)}><span aria-hidden="true">▲</span>High</span>;
  if (risk === "Medium") return <span className={cn(chip, TONE.yellow)}><span aria-hidden="true">●</span>Medium</span>;
  return (
    <span className="inline-flex items-center gap-1">
      <span aria-hidden="true">{risk === "Low" ? "○" : "◌"}</span>
      {risk}
    </span>
  );
}
