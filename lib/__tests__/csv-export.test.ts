import { describe, expect, it } from "vitest";
import { csvCell } from "../csv-export";

describe("csvCell", () => {
  it.each(["=SUM(A1:A9)", "+1+1", "-2+3", "@cmd", "\tcmd", "\rcmd"])("neutralises the formula start in %j", (v) => {
    expect(csvCell(v).replace(/^"/, "")[0]).toBe("'");
  });

  it.each(["\x00cmd", "\x01cmd", "\x0bcmd", "\x0ccmd", "\x1bcmd", "\x1fcmd", "\x7fcmd", "\ncmd"])(
    "neutralises a leading control character in %j",
    (v) => {
      expect(csvCell(v).replace(/^"/, "")[0]).toBe("'");
    },
  );

  it("does not prefix a control character in the middle or a space at the start", () => {
    expect(csvCell("a\x01b")).toBe("a\x01b");
    expect(csvCell(" =1")).toBe(" =1");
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
