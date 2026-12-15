export const mcpContextHeader = 'X-Streaik-Mcp-Context';
const contextEvent = 'streaik.mcp_context';

/** Consume the opt-in extension before the provider SDK sees it. Leave native frames alone. */
export function takeMcpContext(response: Response, observe: (value: unknown) => void): Response {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
  let buffer = '';
  let skippingFrame = false;
  const body = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, string>({
    transform(text, controller) {
      buffer += text;
      for (let delimiter = /\r?\n\r?\n/.exec(buffer); delimiter; delimiter = /\r?\n\r?\n/.exec(buffer)) {
        const frame = buffer.slice(0, delimiter.index);
        const raw = buffer.slice(0, delimiter.index + delimiter[0].length);
        buffer = buffer.slice(raw.length);
        const event = /^event: *([^\r\n]+)/m.exec(frame)?.[1];
        if (!skippingFrame && event === contextEvent) {
          try {
            const data = JSON.parse([...frame.matchAll(/^data: ?([^\r\n]*)/gm)].map(match => match[1]).join('\n'));
            observe({ location: data.location ?? 'gateway', blocks: data.blocks });
          } catch { /* Advisory metadata must not interrupt a reply. */ }
          continue;
        }
        controller.enqueue(raw);
        skippingFrame = false;
      }
      if (buffer.length > 2 * 1024 * 1024) {
        skippingFrame = true;
        controller.enqueue(buffer.slice(0, -3));
        buffer = buffer.slice(-3);
      }
    },
    flush(controller) { if (buffer) controller.enqueue(buffer); },
  })).pipeThrough(new TextEncoderStream());
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
