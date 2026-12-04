import { cn } from "@/lib/utils";

/**
 * A hairline section with the 160 px label column on the left (stacked above the content below 1100 px).
 * Every stage screen is a column of these. The first section on a screen has no top rule.
 */
export function Section({
  id,
  label,
  sub,
  children,
  className,
}: {
  id: string;
  label: string;
  /** Small muted line under the label: a count, a period, a format. */
  sub?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "grid grid-cols-1 gap-2.5 border-t py-5 first:border-t-0 first:pt-1 wide:grid-cols-[160px_minmax(0,1fr)] wide:gap-8 wide:py-6",
        className,
      )}
    >
      <h2 id={id} className="text-[13px] font-semibold leading-[18px]">
        {label}
        {sub != null && <span className="block text-xs font-normal leading-4 text-muted-foreground">{sub}</span>}
      </h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
