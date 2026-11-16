import { describe, expect, it } from "vitest";
import { csvCell } from "../csv-export";

describe("csvCell", () => {
  it.each(["=SUM(A1:A9)", "+1+1", "-2+3", "@cmd", "\tcmd", "\rcmd"])("neutralises the formula start in %j", (v) => {
    expect(csvCell(v).replace(/^"/, "")[0]).toBe("'");
  });

  it("prefixes only at the start of the value", () => {
    expect(csvCell("a=b")).toBe("a=b");
  });

  it("leaves ordinary text and numbers alone", () => {
    expect(csvCell("Ivan Petrov")).toBe("Ivan Petrov");
    expect(csvCell(42)).toBe("42");
  });

  it("quotes commas, quotes and line breaks, doubling inner quotes", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a\nb")).toBe('"a\nb"');
  });

  it("neutralises and quotes a formula that also contains a comma", () => {
    expect(csvCell("=HYPERLINK(a,b)")).toBe('"\'=HYPERLINK(a,b)"');
  });
});
