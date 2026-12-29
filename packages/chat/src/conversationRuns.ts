import { Chat } from '@ai-sdk/react';
import type { ChatMessage, ChatRoute } from '@streaik/gateway';
import type { ChatPreferences } from './chatPreferences';
import type { Conversation } from './conversations';

type Options = NonNullable<ConstructorParameters<typeof Chat<ChatMessage>>[0]>;
type Bindings = Required<Pick<Options, 'transport' | 'onFinish'>>;

// Let the SDK own the transcript, abort controller and native continuation state.
// Bind through the current transport so credential refreshes still take effect.
export class ConversationRuntime {
  readonly chat: Chat<ChatMessage>;
  bindings!: Bindings;

  constructor(readonly conversation: Conversation) {
    this.chat = new Chat<ChatMessage>({
      id: conversation.id, messages: conversation.messages,
      transport: {
        sendMessages: request => this.bindings.transport.sendMessages(request),
        reconnectToStream: request => this.bindings.transport.reconnectToStream(request),
      },
      onFinish: event => this.bindings.onFinish(event),
    });
  }
}

export type RunPhase = 'running' | 'input';
type Run = { runtime: ConversationRuntime; route: ChatRoute; preferences: ChatPreferences; phase: RunPhase };

// A session-scoped external store. Subscribers see membership and phase changes,
// never individual tokens. A new turn must acquire its slot before dispatch.
export class ConversationRuns {
  // Hold the turn through the asynchronous conditional write, before the SDK
  // has a submitted status. A failed claim must never reach the transport.
  private claims = new Map<string, { stopped: boolean }>();
  private active = new Map<string, Run>();
  private listeners = new Set<() => void>();
  private failures = new Map<string, Error>();

  snapshot = (): ReadonlyMap<string, Run> => this.active;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  start(runtime: ConversationRuntime, route: ChatRoute, preferences: ChatPreferences) {
    if (this.active.has(runtime.chat.id)) return false;
    this.update(runtime, route, preferences, 'running');
    return true;
  }

  claiming(id: string) { return this.claims.has(id); }

  stopClaim(id: string) {
    const claim = this.claims.get(id);
    if (!claim) return false;
    claim.stopped = true;
    return true;
  }

  async startScheduled(runtime: ConversationRuntime, route: ChatRoute, preferences: ChatPreferences,
    save: () => Promise<void>, dispatch: () => void) {
    const id = runtime.chat.id;
    if (this.active.has(id)) return;
    const claim = { stopped: false };
    this.claims.set(id, claim);
    this.start(runtime, route, preferences);
    let submitted = false;
    try {
      await save();
      if (claim.stopped) return;
      dispatch();
      submitted = true;
    } finally {
      this.claims.delete(id);
      // Only a dispatched request can publish SDK lifecycle events.
      if (!submitted) this.update(runtime, route, preferences);
    }
  }

  update(runtime: ConversationRuntime, route: ChatRoute, preferences: ChatPreferences, phase?: RunPhase) {
    const { chat } = runtime;
    const current = this.active.get(chat.id);
    if (current && current.runtime !== runtime) return;
    if (!phase && (this.claiming(chat.id) || chat.status === 'submitted' || chat.status === 'streaming')) return;
    if (current?.phase === phase) return;
    this.active = new Map(this.active);
    if (phase) {
      this.failures.delete(chat.id);
      this.active.set(chat.id, { ...(current ?? { runtime, route, preferences }), phase });
    } else {
      if (chat.error) this.failures.set(chat.id, chat.error);
      this.active.delete(chat.id);
    }
    for (const notify of this.listeners) notify();
  }

  failure(id: string) { return this.failures.get(id); }
  forget(id: string) { this.failures.delete(id); }
  stopAll() {
    for (const { runtime } of this.active.values()) {
      if (!this.stopClaim(runtime.chat.id)) void runtime.chat.stop();
    }
  }
}
