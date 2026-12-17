import assert from 'node:assert/strict';
import test from 'node:test';
import { elicitationDateTimeLocal, elicitationDateTimeValue, elicitationDefaults, elicitationFields, isMultilineElicitationText, validateElicitation } from '../packages/chat/src/elicitation.ts';
import { defaultMcpPreferences } from '../packages/chat/src/mcpPreferences.ts';
import { callMcpTool, discoverMcpServer, getMcpPrompt, mcpFailureOutput, readMcpResource } from '../packages/chat/src/mcp.ts';

test('elicitation uses AI Happey multiline thresholds only for unformatted free text', () => {
  assert.equal(isMultilineElicitationText({ type: 'string' }), false);
  assert.equal(isMultilineElicitationText({ type: 'string', maxLength: 255, minLength: 80 }), false);
  assert.equal(isMultilineElicitationText({ type: 'string', maxLength: 256 }), true);
  assert.equal(isMultilineElicitationText({ type: 'string', minLength: 81 }), true);
  assert.equal(isMultilineElicitationText({ type: 'string', format: 'uri', maxLength: 2048 }), false);
  assert.equal(isMultilineElicitationText({ type: 'string', enum: ['a'], maxLength: 256 }), false);
  assert.equal(isMultilineElicitationText({ type: 'string', oneOf: [{ const: 'a', title: 'A' }], minLength: 81 }), false);
  assert.equal(isMultilineElicitationText({ type: 'number' }), false);
});

test('elicitation validates and preserves primitive values and titled or untitled choices', () => {
  const fields = elicitationFields({ type: 'object', required: ['number', 'stamp'], properties: {
    number: { type: 'integer', minimum: 0, maximum: 30 },
    allowed: { type: 'boolean', default: false },
    rating: { type: 'number', default: 0.5 },
    color: { type: 'string', oneOf: [{ const: '', title: 'Clear' }, { const: 'blue', title: 'Blue' }], default: '' },
    sizes: { type: 'array', minItems: 1, maxItems: 2, items: { anyOf: [{ const: 's', title: 'Small' }, { const: 'l', title: 'Large' }] }, default: ['l'] },
    tag: { type: 'string', enum: ['one', 'two'], enumNames: ['First', 'Second'] },
    extra: { type: 'array', items: { type: 'string', enum: ['one', 'two'] }, default: ['missing'] },
    stamp: { type: 'string', format: 'date-time' },
    date: { type: 'string', format: 'date', default: '2026-11-25' },
    address: { type: 'string', format: 'email' },
    uri: { type: 'string', format: 'uri' },
    note: { type: 'string', minLength: 2, maxLength: 4 },
  } });
  const values = elicitationDefaults(fields);
  assert.deepEqual([...validateElicitation(fields, values).errors], [['number', 'required'], ['stamp', 'required']]);
  assert.deepEqual(fields.find(field => field.name === 'color').options[0], { const: '', title: 'Clear' });
  assert.equal(fields.find(field => field.name === 'tag').options[1].title, 'Second');
  for (const [name, value] of Object.entries({ number: '2.5', stamp: '2026-02-30T12:00:00Z', sizes: ['s', 's'], date: '2026-02-29',
    address: 'not-an-email', note: '💬', uri: '/relative/path' })) values.set(name, value);
  assert.equal(validateElicitation(fields, values).errors.size, 7);
  for (const [name, value] of Object.entries({ number: '0', stamp: '2024-02-29T12:00:00+01:00', sizes: ['s', 'l'], date: '2024-02-29',
    address: 'a@example.test', note: '💬a', uri: 'mailto:a@example.test' })) values.set(name, value);
  values.set('extra-key-from-client', 'ignored');
  assert.deepEqual(validateElicitation(fields, values), { errors: new Map(), content: {
    number: 0, allowed: false, rating: 0.5, color: '', sizes: ['s', 'l'], stamp: '2024-02-29T12:00:00+01:00', date: '2024-02-29',
    address: 'a@example.test', note: '💬a', uri: 'mailto:a@example.test',
  } });
});

test('elicitation date-time edits respect local offsets, seconds, and daylight saving', () => {
  const tz = process.env.TZ;
  process.env.TZ = 'Europe/Amsterdam';
  try {
    assert.equal(elicitationDateTimeLocal('2026-07-28T12:00:01.23-04:00'), '2026-07-28T18:00:01.230');
    assert.equal(elicitationDateTimeValue('2026-07-28T18:00:01.23'), '2026-07-28T16:00:01.230Z');
    assert.equal(elicitationDateTimeValue('2026-12-28T00:00'), '2026-12-27T23:00:00Z');
    assert.equal(elicitationDateTimeValue('2026-03-29T02:30'), undefined); // Skipped by the DST transition.
    assert.equal(elicitationDateTimeValue('2026-02-30T12:00'), undefined);
  } finally {
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  }
});

const server = { id: 'fixture', title: 'Model Context Utils', endpoint: 'https://fixture.example.test/mcp', requestHeaders: () => ({}) };
const tool = { server, name: 'mcp_fixture_example', remoteName: 'example', inputSchema: { type: 'object' } };
const signal = () => new AbortController().signal;
const requests = {
  form: { method: 'elicitation/create', params: { mode: 'form', message: 'Choose',
    requestedSchema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] } } },
  url: { method: 'elicitation/create', params: { mode: 'url', message: 'Open', url: 'https://fixture.example.test/form', elicitationId: 'session' } },
};
const capsKey = 'io.modelcontextprotocol/clientCapabilities';

function remote(t, action, capabilities = { tools: {}, prompts: {}, resources: {} }) {
  return t.mock.method(globalThis, 'fetch', async (request, options) => {
    assert.equal(request.url, server.endpoint);
    assert.equal(request.method, 'POST');
    assert.equal(options.headers.has('Mcp-Session-Id'), false);
    const rpc = await request.json();
    if (rpc.method === 'notifications/cancelled') return new Response(null, { status: 202 });
    const result = rpc.method === 'server/discover' ? { supportedVersions: ['2026-07-28'], capabilities }
      : await action(rpc, options);
    if (result instanceof Response) return result;
    return Response.json({ jsonrpc: '2.0', id: rpc.id, result });
  });
}

test('resource reads forward optional paging metadata and retain the next cursor', async (t) => {
  const uri = 'fixture://resource';
  const inputs = [];
  remote(t, ({ method, params }) => {
    assert.equal(method, 'resources/read');
    inputs.push(params);
    const second = params._meta?.cursor === 'line:1';
    return { resultType: 'complete', ttlMs: 0, cacheScope: 'private', contents: [{ uri, text: second ? 'Second' : 'First',
      ...(second ? {} : { _meta: { nextCursor: 'line:1' } }) }] };
  });
  const first = await readMcpResource(server, uri, signal(), undefined, { limit: 1 });
  assert.equal(first.nextCursor, 'line:1');
  assert.equal(first.contents[0].text, 'First');
  const second = await readMcpResource(server, uri, signal(), undefined, { cursor: first.nextCursor, limit: 1 });
  assert.equal(second.nextCursor, undefined);
  assert.equal(second.contents[0].text, 'Second');
  await readMcpResource(server, uri, signal());
  assert.deepEqual(inputs.map(params => [params.uri, params._meta?.cursor, params._meta?.limit]),
    [[uri, undefined, 1], [uri, 'line:1', 1], [uri, undefined, undefined]]);
});

test('remote tool errors and resource protocol errors reach the model as text error results', async (t) => {
  const content = [{ type: 'text', text: 'Graph rejected this operation (HTTP 400).' }];
  const detail = 'Microsoft Graph request failed (HTTP 400) [Request_UnsupportedQuery]: Filter not supported.';
  remote(t, ({ id, method }) => method === 'tools/call' ? { resultType: 'complete', isError: true, content } : Response.json({
    jsonrpc: '2.0', id, error: { code: -32603, message: detail, data: { private: 'do not forward' } },
  }));
  assert.deepEqual((await callMcpTool(tool, {}, signal())).output, { isError: true, content });
  await assert.rejects(readMcpResource(server, 'fixture://resource', signal()), error => {
    const output = mcpFailureOutput(error);
    assert.equal(output.isError, true);
    assert.equal(output.content[0].type, 'text');
    assert.ok(output.content[0].text.includes(detail));
    assert.ok(!output.content[0].text.includes('do not forward'));
    return true;
  });
});

test('discovery keeps long remote names and sends the original name over MCP', async (t) => {
  const name = 'graph_outlook_calendar_permissions_create';
  const configured = { ...server, id: 'microsoft_outlookcalen' };
  remote(t, ({ method, params }) => {
    if (method === 'tools/list') return { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [{ name, inputSchema: { type: 'object' } }] };
    assert.equal(method, 'tools/call');
    assert.equal(params.name, name);
    return { resultType: 'complete', content: [] };
  }, { tools: {} });
  const discovery = await discoverMcpServer(configured, signal());
  assert.equal(discovery.tools.length, 1);
  assert.match(discovery.tools[0].settingsKey, /^[\w-]{1,64}$/);
  assert.equal(discovery.tools[0].remoteName, name);
  assert.equal((await discoverMcpServer(configured, signal())).tools[0].settingsKey, discovery.tools[0].settingsKey);
  await callMcpTool(discovery.tools[0], {}, signal());
});

test('discovery rewrites punctuated server IDs without renaming valid aliases or MCP wire names', async (t) => {
  const name = 'get_report-v2';
  const content = [{ type: 'text', text: 'Report found' }];
  remote(t, ({ method, params }) => {
    if (method === 'tools/list') return { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [{ name, inputSchema: { type: 'object' } }] };
    assert.equal(method, 'tools/call');
    assert.equal(params.name, name);
    return { resultType: 'complete', content };
  }, { tools: {} });
  const discover = async id => {
    const { tools } = await discoverMcpServer({ ...server, id }, signal());
    assert.equal(tools.length, 1);
    return tools[0];
  };
  const id = 'plugin:reports/détail';
  const first = await discover(id);
  const second = await discover('plugin:reports/d.tail');
  const prefix = `mcp_plugin_reports_d_tail_${name}`;
  for (const tool of [first, second]) {
    assert.match(tool.settingsKey, /^[A-Za-z0-9_-]{1,64}$/);
    assert.equal(tool.settingsKey.slice(0, -17), prefix);
    assert.equal(tool.remoteName, name);
  }
  assert.equal((await discover(id)).settingsKey, first.settingsKey);
  assert.notEqual(first.settingsKey, second.settingsKey);
  assert.equal((await discover('plugin_reports_d_tail')).settingsKey, prefix);
  assert.deepEqual((await callMcpTool(first, {}, signal())).output, { content });
});

test('the pinned SDK advertises form support and resumes tools, prompts, and resources with typed responses', async (t) => {
  const state = 'opaque-state/ü+42';
  const replies = {
    'tools/call': { content: [{ type: 'text', text: 'Tool finished' }] },
    'prompts/get': { messages: [{ role: 'user', content: { type: 'text', text: 'Prompt finished' } }] },
    'resources/read': { ttlMs: 0, cacheScope: 'private', contents: [{ uri: 'fixture://resource', text: 'Resource finished' }] },
  };
  const actions = { 'tools/call': { action: 'accept', content: { answer: 'typed value' } }, 'prompts/get': { action: 'decline' }, 'resources/read': { action: 'cancel' } };
  for (const [method, invoke] of Object.entries({
    'tools/call': ask => callMcpTool(tool, { original: 42 }, signal(), defaultMcpPreferences, ask),
    'prompts/get': ask => getMcpPrompt(server, 'example', { original: '42' }, signal(), ask),
    'resources/read': ask => readMcpResource(server, 'fixture://resource', signal(), ask),
  })) await t.test(method, async sub => {
    const legs = [];
    remote(sub, rpc => {
      assert.equal(rpc.method, method);
      assert.deepEqual(rpc.params._meta[capsKey].elicitation, { form: {} });
      legs.push(rpc);
      return legs.length === 1 ? { resultType: 'input_required', requestState: state, inputRequests: { question: requests.form } }
        : { resultType: 'complete', ...replies[method] };
    });
    await invoke(async (params, source, formSignal) => {
      assert.equal(params.requestedSchema.properties.answer.type, 'string');
      assert.deepEqual(source, { title: server.title, origin: new URL(server.endpoint).origin });
      assert.equal(formSignal.aborted, false);
      return actions[method];
    });
    assert.equal(legs.length, 2);
    assert.notEqual(legs[0].id, legs[1].id);
    assert.equal(legs[1].params.requestState, state);
    assert.deepEqual(legs[1].params.inputResponses, { question: actions[method] });
    for (const key of ['name', 'arguments', 'uri']) assert.deepEqual(legs[1].params[key], legs[0].params[key]);
    if (method === 'tools/call') assert.ok('progressToken' in legs[0].params._meta);
  });
});

test('disabled and unsupported URL requests open no form and cannot resume a tool', async (t) => {
  for (const enabled of [false, true]) await t.test(enabled ? 'URL' : 'disabled', async sub => {
    let calls = 0;
    remote(sub, ({ params }) => {
      calls++;
      assert.deepEqual(params._meta[capsKey]?.elicitation, enabled ? { form: {} } : undefined);
      assert.equal(params._meta.progressToken, undefined);
      return { resultType: 'input_required', requestState: 'not-resumed', inputRequests: { question: enabled ? requests.url : requests.form } };
    });
    let prompts = 0;
    await assert.rejects(callMcpTool(tool, {}, signal(), { ...defaultMcpPreferences, formElicitation: enabled, resetTimeoutOnProgress: false }, async () => {
      prompts++;
      return { action: 'accept', content: {} };
    }));
    assert.equal(prompts, 0);
    assert.equal(calls, 1);
  });
});

test('aborting the whole MCP operation dismisses outstanding form input without a continuation', async (t) => {
  const controller = new AbortController();
  let calls = 0;
  remote(t, () => {
    calls++;
    return { resultType: 'input_required', inputRequests: { question: requests.form } };
  });
  await assert.rejects(callMcpTool(tool, {}, controller.signal, defaultMcpPreferences, (_params, _source, formSignal) => {
    const wait = new Promise((_resolve, reject) => formSignal.addEventListener('abort', () => reject(formSignal.reason), { once: true }));
    controller.abort();
    return wait;
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('tool progress can extend the configured timeout but not the hard deadline', async (t) => {
  for (const scenario of ['complete after progress', 'timeout without reset', 'hard deadline']) await t.test(scenario, async sub => {
    sub.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    sub.mock.method(AbortSignal, 'timeout', (delay) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), delay);
      return controller.signal;
    });
    const resetTimeoutOnProgress = scenario !== 'timeout without reset';
    const streamOpened = Promise.withResolvers();
    remote(sub, ({ id, method, params }, { signal }) => {
      assert.equal(method, 'tools/call');
      assert.equal('progressToken' in params._meta, resetTimeoutOnProgress);
      const encoder = new TextEncoder();
      const stream = new ReadableStream({ start(controller) {
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        const frame = value => controller.enqueue(encoder.encode(`data: ${JSON.stringify({ jsonrpc: '2.0', ...value })}\n\n`));
        streamOpened.resolve({ progress: value => frame({ method: 'notifications/progress', params: { progressToken: params._meta.progressToken, progress: value } }),
          complete: () => { frame({ id, result: { resultType: 'complete', content: [] } }); controller.close(); } });
      } });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    });
    const outcome = callMcpTool(tool, {}, signal(), { ...defaultMcpPreferences, toolTimeoutMinutes: 1, resetTimeoutOnProgress })
      .then(value => ({ value }), error => ({ error }));
    const stream = await streamOpened.promise;
    const flush = () => new Promise(resolve => setImmediate(resolve));
    await flush();
    if (!resetTimeoutOnProgress) {
      sub.mock.timers.tick(60_000);
      assert.match((await outcome).error.message, /timed out/i);
    } else {
      sub.mock.timers.tick(40_000);
      stream.progress(1);
      await flush();
      sub.mock.timers.tick(40_000);
      if (scenario === 'complete after progress') {
        stream.complete();
        assert.deepEqual((await outcome).value.output, { content: [] });
      } else {
        stream.progress(2);
        await flush();
        sub.mock.timers.tick(40_000);
        assert.match((await outcome).error.message, /timed out/i);
      }
    }
  });
});
