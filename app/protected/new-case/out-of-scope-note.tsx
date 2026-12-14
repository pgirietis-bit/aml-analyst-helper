// A fixed line under the overall risk on the New case page: what the tool does not check.
// UI text only: it is not part of the AI payload, the draft, the copies or the CSV export.

export const OUT_OF_SCOPE_NOTE =
  "This tool does not check sanctions, PEP or adverse-media lists, KYC documents or blockchain data.";

export function OutOfScopeNote() {
  return <p className="text-sm text-muted-foreground">{OUT_OF_SCOPE_NOTE}</p>;
}
