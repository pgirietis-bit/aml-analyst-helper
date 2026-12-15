import { cn } from "@/lib/utils";

/**
 * A numbered source in the narrative draft. Small so it doesn't interrupt reading,
 * but its click target is 24 × 24 px (the ::after extends it by 3 px each side).
 * The same source keeps its number everywhere in the draft.
 */
export function SourceRef({
  n,
  rowsLabel,
  active,
  onClick,
}: {
  n: number;
  /** "rows 2, 3, 8, 9" or "COMPANY_1": read out by screen readers. */
  rowsLabel: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={`Source ${n}: ${rowsLabel}`}
      className={cn(
        "relative ml-1 inline-flex h-[18px] min-w-[18px] items-center justify-center border px-1 align-[2px] font-mono text-[11px] font-medium leading-4",
        "after:absolute after:-inset-[3px] after:content-['']",
        active ? "border-foreground bg-foreground text-card" : "border-input bg-card text-foreground hover:border-foreground",
      )}
    >
      {n}
    </button>
  );
}
