import type { SessionToolAskFormResult } from '@/core/session-tools/askFormSpec';

/**
 * How a form can still be answered after the harness gave up on the call (its timeout or a
 * disconnect), or after the call returned a request. Without it, that cancellation closes the form
 * like any other abort, and the form cannot ask the agent at all.
 */
export interface LateFormAnswer {
  /** The harness giving up on the call; the form detaches instead of closing. */
  readonly nativeCancel: AbortSignal;
  /** Ends a waiting form: the binding that owned the call was released. */
  readonly lifetime: AbortSignal;
  /** Sends a user message through the session: the user's answer, or a request to the agent. Rejects when it cannot, and the form stays open. */
  send(message: LateFormMessage): Promise<void>;
}

/** What the late channel carries: the answer as `<form_response>`, or a request as `<form_request>`. */
export type LateFormMessage =
  | { readonly kind: 'answer'; readonly title?: string; readonly values: Readonly<Record<string, unknown>> }
  | { readonly kind: 'request'; readonly formId: string; readonly title?: string; readonly request: string; readonly values: Readonly<Record<string, unknown>> };

export type FormPhase = 'attached' | 'awaiting' | 'detached' | 'requesting' | 'delivering';

/** What the user does (answer, ask, cancel), what the agent does (continue), and what the harness or the session does. */
export type FormEvent = 'answer' | 'ask' | 'cancel' | 'continue' | 'detach' | 'lifetimeEnd' | 'delivered' | 'deliveryFailed';

/** `done` removes the form from the pending map; `reopen` returns a failed send to the phase it started from. */
export type FormNext = FormPhase | 'done' | 'reopen';

/**
 * The lifecycle as one table. `attached`: the call waits for the user. `awaiting`: the call returned
 * a request, the form stays open, and the agent may continue it by its id. `detached`: the harness
 * gave up on the call, and the user's answer goes out as a message. `requesting`: a question is
 * sending from a waiting or detached form; the form is awaiting once it lands. `delivering`: an
 * answer is sending. `lifetimeEnd` closes a form in any phase, since the session ended it or dismissed
 * it. A form that does not block the session is any phase but `attached`.
 */
const TRANSITIONS: Readonly<Record<FormPhase, Readonly<Partial<Record<FormEvent, FormNext>>>>> = {
  attached: { answer: 'done', cancel: 'done', ask: 'awaiting', detach: 'detached', lifetimeEnd: 'done' },
  awaiting: { answer: 'delivering', ask: 'requesting', cancel: 'done', continue: 'attached', lifetimeEnd: 'done' },
  detached: { answer: 'delivering', ask: 'requesting', cancel: 'done', lifetimeEnd: 'done' },
  requesting: { cancel: 'done', delivered: 'awaiting', deliveryFailed: 'reopen', lifetimeEnd: 'done' },
  delivering: { delivered: 'done', deliveryFailed: 'reopen', lifetimeEnd: 'done' },
};

/** The next phase for an event, or undefined when the event does not apply in this phase (the event is then ignored or refused). */
export function nextFormPhase(phase: FormPhase, event: FormEvent): FormNext | undefined {
  return TRANSITIONS[phase][event];
}

/** Whether a form in this phase holds the session until the user answers it. */
export function blocksSession(phase: FormPhase): boolean {
  return phase === 'attached';
}

/**
 * A form's life while it is pending. Each phase carries only the data it uses: the attached call's
 * resolver, and the late channel once the form can be answered after the call is gone. A send carries
 * the phase it started from, which a failed send returns to. `release` drops the listeners of the phase.
 */
export type FormLife =
  | { readonly phase: 'attached'; readonly late?: LateFormAnswer; readonly resolve: (result: SessionToolAskFormResult) => void; readonly release: () => void }
  | { readonly phase: 'awaiting' | 'detached'; readonly late: LateFormAnswer; readonly release: () => void }
  | { readonly phase: 'requesting' | 'delivering'; readonly late: LateFormAnswer; readonly reopen: 'awaiting' | 'detached'; readonly release: () => void };
