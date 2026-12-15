import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MoneyFlow } from "../../components/case-ui/money-flow";
import type { Transaction } from "../types";

const tx: Transaction = {
  rowNumber: 2,
  date: new Date(Date.UTC(2026, 0, 1)),
  direction: "IN",
  amount: 100,
  currency: "EUR",
  counterpartyName: "Counterparty",
  counterpartyIban: null,
  counterpartyCountry: "LT",
  paymentType: "SEPA",
  paymentDesc: "",
  paymentStatus: "accepted",
  isAtm: false,
};

describe("MoneyFlow wrapper", () => {
  // The width observer attaches once, on mount. If the wrapper were missing while there is no data,
  // it would never attach and the chart would keep its default width.
  it("always renders the wrapper, also with no transactions", () => {
    const html = renderToStaticMarkup(<MoneyFlow transactions={[]} flags={[]} className="extra" />);
    expect(html).toBe('<div class="w-full extra"></div>');
  });

  it("renders the chart inside the same wrapper when there are transactions", () => {
    const html = renderToStaticMarkup(<MoneyFlow transactions={[tx]} flags={[]} className="extra" />);
    expect(html.startsWith('<div class="w-full extra"><svg')).toBe(true);
  });
});
