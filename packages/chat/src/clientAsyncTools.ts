import { asyncWaitName, asyncWaitSeconds, nativeAsyncReplayKey } from '@streaik/gateway';
import type { AsyncDialect, ChatMessage, NativeAsyncTurn } from '@streaik/gateway';
import { withoutToolResultMetadata } from './toolOutputContent.ts';

const field = 'task_handle';
type Item = Record<string, unknown>;
type Job = { id: string; done: Promise<void>; result?: { output: unknown; failed: boolean }; delivered?: true };
const object = (value: unknown): Item | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Item : undefined;

export class ClientAsyncTools {
  readonly controller = new AbortController();
  readonly handled = new Set<string>();
  private readonly jobs = new Map<string, Job>();
  private readonly ids = new Set<string>();
  readonly dialect: AsyncDialect;
  constructor(dialect: AsyncDialect, history: readonly ChatMessage[], model?: string, agent?: string) {
    this.dialect = dialect;
    if (dialect !== 'responses') return;
    for (const message of history) {
      const replay = object(message.metadata?.[nativeAsyncReplayKey]);
      if (replay?.dialect !== dialect || replay.agent !== agent || model && replay.model !== model || !Array.isArray(replay.items)) continue;
      for (const item of replay.items) {
        if (item?.type !== 'function_call' || item.async !== true || typeof item.arguments !== 'string') continue;
        try {
          const handle = object(JSON.parse(item.arguments))?.[field];
          if (typeof handle === 'string') this.jobs.set(handle, { id: '', done: Promise.resolve(), delivered: true });
        } catch { /* Old malformed history is not an executable call. */ }
      }
    }
  }
  get waitName() { return asyncWaitName(this.dialect); }
  get pending() { return [...this.jobs.values()].some(job => !job.delivered); }
  get signal() { return this.controller.signal; }

  hasNativeCall(turn: NativeAsyncTurn, id: string, name: string, asynchronous = false) {
    const messages = this.dialect === 'messages';
    return turn.items.some(item => item.type === (messages ? 'tool_use' : 'function_call') && item.name === name
      && (messages ? item.id : item.call_id) === id && (item.caller == null || object(item.caller)?.type === 'direct')
      && (!asynchronous || messages || item.async === true));
  }

  executionInput(input: unknown, id: string, needsHandle: boolean): { input: unknown; key: string } {
    if (this.dialect === 'messages') return { input, key: id };
    const args = object(input);
    if (!args || !Object.hasOwn(args, field)) {
      if (needsHandle) throw new Error('Missing async task handle.');
      return { input, key: id };
    }
    const { [field]: key, ...original } = args;
    if (typeof key !== 'string' || !key.length || key.length > 128 || /[\s\p{Cc}]/u.test(key)) throw new Error('Invalid async task handle.');
    return { input: original, key };
  }

  validateLaunches(keys: readonly string[]) {
    if (this.ids.size + keys.length > 32 || new Set(keys).size !== keys.length || keys.some(key => this.jobs.has(key)))
      throw new Error('The model reused an async task handle or reached the async tool limit.');
  }

  earlierIds() { return new Set(this.ids); }
  launch(id: string, key: string, run: (signal: AbortSignal) => Promise<unknown>) {
    this.signal.throwIfAborted();
    this.ids.add(id);
    const job: Job = { id, done: Promise.resolve() };
    this.jobs.set(key, job);
    const deadline = AbortSignal.any([this.signal, AbortSignal.timeout(600_000)]);
    job.done = Promise.resolve().then(() => abortableJob(run, deadline)).then(output => {
      job.result = { output, failed: object(output)?.isError === true };
    }, () => { job.result = { output: 'The tool did not complete.', failed: true }; });
    return this.dialect === 'messages' ? this.result(id, `Tool call ${id} is still running.`, 'running') : undefined;
  }

  result(id: string, output: string, status?: 'running' | 'failed'): Item {
    return this.dialect === 'messages' ? { type: 'tool_result', tool_use_id: id, content: output, ...(status && { status }) }
      : { type: 'function_call_output', call_id: id, output };
  }

  async collect(wait: { id: string; input: unknown } | undefined, earlier: ReadonlySet<string>, onlyWait: boolean) {
    const messages = this.dialect === 'messages';
    const input = object(wait?.input);
    const handles = !messages && wait ? input?.task_handles : undefined;
    if (!messages && wait && (!Array.isArray(handles) || handles.length < 1 || handles.length > 32 || new Set(handles).size !== handles.length
      || handles.some(value => typeof value !== 'string' || !value.length || value.length > 128))) throw new Error('Invalid Wait arguments.');
    const requested = Array.isArray(handles) ? new Set(handles) : undefined;
    const eligible = [...this.jobs].filter(([key, job]) => !job.delivered && (!messages || earlier.has(job.id)) && (!requested || requested.has(key)));
    const started = Date.now();
    if (onlyWait && eligible.length && (!messages || !eligible.some(([, job]) => job.result))) {
      const limit = input?.timeout_seconds;
      if (messages && limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0)) throw new Error('Invalid Wait timeout.');
      const seconds = messages && typeof limit === 'number' ? Math.min(limit, asyncWaitSeconds) : asyncWaitSeconds;
      const promises = eligible.map(([, job]) => job.done);
      if (seconds) await waitUntil(messages || !wait ? Promise.race(promises) : Promise.all(promises), this.signal, seconds * 1000);
    }
    this.signal.throwIfAborted();
    const completed: { id: string; output: unknown }[] = [];
    const late: Item[] = [];
    const completedHandles: string[] = [];
    for (const [key, job] of eligible) {
      if (!job.result) continue;
      const { output, failed } = job.result;
      const wire = withoutToolResultMetadata(output);
      late.push(this.result(job.id, messages ? JSON.stringify(wire) ?? 'null' : JSON.stringify({ task_handle: key, output: wire, is_error: failed }), failed ? 'failed' : undefined));
      completed.push({ id: job.id, output });
      completedHandles.push(key);
      job.delivered = true;
    }
    const status = messages ? late.length ? 'A result arrived.' : this.pending ? `No news. The wait ended after ${Math.floor((Date.now() - started) / 1000)} seconds.` : 'No call is running.'
      : JSON.stringify({ status: [...requested ?? []].every(key => this.jobs.get(key)?.delivered) ? 'completed' : 'pending_or_unknown', completed_task_handles: completedHandles });
    if (wait) {
      const answer = this.result(wait.id, status);
      if (messages) late.unshift(answer); else late.push(answer);
      completed.push({ id: wait.id, output: status });
    }
    if (!wait && onlyWait && !late.length && this.pending) throw new Error('Pending tools did not finish before the continuation deadline.');
    return { late, completed };
  }

  replay(turn: NativeAsyncTurn, results: Item[]) {
    if (this.dialect === 'responses') return [...turn.items, ...results];
    return [...(turn.items.length ? [{ role: 'assistant', content: turn.items }] : []), ...(results.length ? [{ role: 'user', content: results }] : [])];
  }

  appendReplay(prior: Item[], turn: NativeAsyncTurn, results: Item[]) {
    const previous = prior.at(-1);
    if (this.dialect === 'messages' && !turn.items.length && previous?.role === 'user' && Array.isArray(previous.content)) {
      // Omitting an empty assistant response would otherwise merge two user turns
      // with both running and final results for the same tool call.
      const finals = new Set(results.map(result => result.tool_use_id));
      return [...prior.slice(0, -1), { ...previous, content: [
        ...previous.content.filter(block => block.status !== 'running' || !finals.has(block.tool_use_id)), ...results,
      ] }];
    }
    return [...prior, ...this.replay(turn, results)];
  }
}

async function abortableJob(run: (signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  try {
    const canceled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    return await Promise.race([Promise.resolve().then(() => { signal.throwIfAborted(); return run(signal); }), canceled]);
  } finally { signal.removeEventListener('abort', abort); }
}

async function waitUntil(work: Promise<unknown>, signal: AbortSignal, milliseconds: number) {
  signal.throwIfAborted();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  try {
    await Promise.race([work, new Promise<void>((resolve, reject) => {
      timeout = setTimeout(resolve, milliseconds);
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally { if (timeout !== undefined) clearTimeout(timeout); signal.removeEventListener('abort', abort); }
}
