/** The stream broke its own rules (a line that is not JSON, a line that never ends). Never shown to the user as such. */
export class StreamProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StreamProtocolError";
  }
}

/** The biggest line accepted: a whole plan is one line, and a plan is a few MB at most. */
export const MAX_LINE_CHARS = 16_000_000;

/**
 * Cuts a text stream into lines. Chunks can end anywhere (inside a line, between the CR and the LF): the pending part
 * is kept until its newline arrives. Blank lines are skipped.
 */
export class NdjsonSplitter {
  private pending = "";

  push(chunk: string): string[] {
    const text = this.pending + chunk;
    const parts = text.split("\n");
    this.pending = parts.pop() ?? "";
    if (this.pending.length > MAX_LINE_CHARS) throw new StreamProtocolError("line too long");
    return parts.map((p) => p.replace(/\r$/, "")).filter((p) => p.trim() !== "");
  }

  /** The stream ended: a last line without its newline still counts. */
  flush(): string[] {
    const rest = this.pending.replace(/\r$/, "");
    this.pending = "";
    return rest.trim() === "" ? [] : [rest];
  }
}
