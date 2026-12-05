import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readUIMessageStream } from 'ai';
import { decisionActivity, decisionActivityDisplayInput, isDecisionActivity, routeDecisionActivity, withDecisionActivity, withoutDecisionActivity } from '../packages/chat/src/decisionActivity.ts';

const choice = { endpoint: '/v1/decisions', model: 'example/router', instructions: 'Choose the best candidate.',
  choices: [{ value: 'example/a', description: 'First' }, { value: 'example/b', description: 'Second' }] };

test('saved decision cards leave synthetic pricing labels out of the display without mutating stored inputs', () => {
  const rates = { input: 0.01, output: 0.05, cacheRead: 0, cacheWrite: 0.03 };
  const storedDescription = { name: 'A', pricing: { currency: 'USD', unit: 'token', ...rates } };
  const input = { ...choice, choices: [{ value: 'example/a', description: JSON.stringify(storedDescription) }, choice.choices[1]] };
  const display = decisionActivityDisplayInput(input);
  assert.deepEqual(JSON.parse(display.choices[0].description), { name: 'A', pricing: rates });
  assert.strictEqual(display.choices[1], choice.choices[1]);
  assert.deepEqual(JSON.parse(input.choices[0].description), storedDescription);
  assert.strictEqual(decisionActivityDisplayInput(display), display);
});

test('decision chunks use the reply ID and save sanitized, provider-executed routing activity', async () => {
  const agent = { name: 'Agent', description: 'An agent', instructions: 'Explain the result.' };
  const frames = decisionActivity({ ...choice, input: 'private conversation' }, { ...agent, conversation: 'private history' },
    { selectedModel: 'example/b' });
  const routeChoice = { ...choice, currentRoute: '/api/chat', choices: [
    { value: '/api/chat', description: 'API Chat' }, { value: '/v1/responses', description: 'Responses' },
  ] };
  const routeOutput = { selectedRoute: '/v1/responses', confidence: 0.85 };
  frames.push(...routeDecisionActivity({ ...routeChoice, input: 'private conversation' }, routeOutput));
  const metadata = { model: 'example/b', timestamp: '2026-01-01T00:00:00Z' };
  const reply = ReadableStream.from([{ type: 'start', messageId: 'reply-id', messageMetadata: metadata },
    { type: 'text-start', id: 'text' }, { type: 'text-delta', id: 'text', delta: 'Answer' }, { type: 'text-end', id: 'text' }]);
  let message;
  for await (const item of readUIMessageStream({ stream: withDecisionActivity({ stream: reply }, frames) })) message = item;
  assert.equal(message.id, 'reply-id');
  assert.deepEqual(message.metadata, metadata);
  const [part, route, text] = message.parts;
  assert.equal(isDecisionActivity(part), true);
  assert.deepEqual(part.input, { ...choice, agent });
  assert.deepEqual(part.output, { selectedModel: 'example/b' });
  assert.equal(isDecisionActivity(route), true);
  assert.equal(route.type, 'dynamic-tool');
  assert.equal(route.providerExecuted, true);
  assert.equal(route.state, 'output-available');
  assert.deepEqual(route.input, routeChoice);
  assert.deepEqual(route.output, routeOutput);
  assert.equal(text.text, 'Answer');

  const otherTool = { ...route, toolCallId: 'provider-tool-id' };
  const decisionOnly = { id: 'decision-only', role: 'assistant', parts: [{ type: 'step-start' }, route] };
  const history = [decisionOnly, { ...message, parts: [part, route, otherTool, text] }];
  assert.deepEqual(withoutDecisionActivity(history), [{ ...message, parts: [otherTool, text] }]);
  assert.equal(history[1].parts.length, 4);
});

test('failed decision activity is readable before the original error propagates', async () => {
  const failure = new Error('Routing failed');
  const frames = decisionActivity(choice, undefined);
  const stream = withDecisionActivity({ error: failure }, frames);
  let message;
  let reported;
  for await (const item of readUIMessageStream({ stream, onError: error => { reported = error; } })) message = item;
  assert.equal(reported, failure);
  const [part] = message.parts;
  assert.equal(isDecisionActivity(part), true);
  assert.equal(part.state, 'output-error');
  assert.deepEqual(part.input, choice);
});
