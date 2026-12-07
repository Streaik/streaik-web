export function createTextOutput(maxChars: number) {
  const chunks: string[] = [];
  let remaining = maxChars;
  let truncated = false;
  return {
    get remaining() { return remaining; },
    get truncated() { return truncated; },
    append(text: string) {
      const length = Math.min(remaining, text.length);
      if (length) chunks.push(text.slice(0, length));
      remaining -= length;
      if (length < text.length) truncated = true;
    },
    truncate() { truncated = true; },
    result() { return { text: chunks.join(''), truncated }; },
  };
}
