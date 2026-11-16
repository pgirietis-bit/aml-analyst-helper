export type Direction = "IN" | "OUT";

export type PaymentStatus = "accepted" | "rejected" | "in_progress";

export type Transaction = {
  /** Line number in the CSV file (header is line 1, first data row is line 2). */
  rowNumber: number;
  date: Date;
  direction: Direction;
  amount: number;
  currency: string;
  counterpartyName: string;
  counterpartyIban: string | null;
  counterpartyCountry: string;
  paymentType: string;
  paymentDesc: string;
  paymentStatus: PaymentStatus;
  isAtm: boolean;
};
