import { describe, expect, it } from "vitest";
import { MAX_LINE_CHARS, NdjsonSplitter, StreamProtocolError } from "./ndjson";

describe("NdjsonSplitter", () => {
  it("returns every complete line of a chunk and keeps the rest", () => {
    const s = new NdjsonSplitter();
    expect(s.push('{"a":1}\n{"b":2}\n{"c"')).toEqual(['{"a":1}', '{"b":2}']);
    expect(s.push(":3}\n")).toEqual(['{"c":3}']);
    expect(s.flush()).toEqual([]);
  });

  it("joins a line that is cut at any byte", () => {
    const text = '{"event":"stage","stage":"routing"}\n{"event":"done"}\n';
    for (let cut = 1; cut < text.length; cut++) {
      const s = new NdjsonSplitter();
      const lines = [...s.push(text.slice(0, cut)), ...s.push(text.slice(cut)), ...s.flush()];
      expect(lines, `cut at ${cut}`).toEqual(['{"event":"stage","stage":"routing"}', '{"event":"done"}']);
    }
  });

  it("accepts CRLF, skips blank lines and keeps a last line that has no newline", () => {
    const s = new NdjsonSplitter();
    expect(s.push('{"a":1}\r\n\r\n\n{"b":2}')).toEqual(['{"a":1}']);
    expect(s.flush()).toEqual(['{"b":2}']);
    expect(s.flush()).toEqual([]);
  });

  it("refuses a line that never ends (hostile or broken server)", () => {
    const s = new NdjsonSplitter();
    s.push("x".repeat(MAX_LINE_CHARS - 1));
    expect(() => s.push("xx")).toThrow(StreamProtocolError);
  });
});
