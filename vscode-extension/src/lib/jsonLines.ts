/**
 * Splitting a byte stream into lines: the framing of the agent protocol
 * (ADR-0005). JSON never contains a raw newline, so each line is one message.
 */

/** The longest line kept; the server caps its own input at 16 MiB too. */
export const MAX_LINE_CHARS = 16 * 1024 * 1024;

export class LineDecoder {
  private buffer = '';
  private skipping = false;

  /**
   * Adds text read from the stream and returns the lines it completed,
   * without their line endings. A line longer than {@link MAX_LINE_CHARS}
   * is dropped, and `onOverflow` is told.
   */
  push(text: string, onOverflow: () => void = () => undefined): string[] {
    const lines: string[] = [];
    let start = 0;
    let end = text.indexOf('\n');
    while (end !== -1) {
      const line = this.buffer + text.slice(start, end);
      this.buffer = '';
      if (this.skipping) {
        this.skipping = false;
      } else {
        lines.push(line.endsWith('\r') ? line.slice(0, -1) : line);
      }
      start = end + 1;
      end = text.indexOf('\n', start);
    }
    if (!this.skipping) {
      this.buffer += text.slice(start);
      if (this.buffer.length > MAX_LINE_CHARS) {
        this.buffer = '';
        this.skipping = true;
        onOverflow();
      }
    }
    return lines;
  }
}
