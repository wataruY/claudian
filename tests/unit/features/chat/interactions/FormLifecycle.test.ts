import { blocksSession, type FormEvent, type FormPhase, nextFormPhase } from '@/features/chat/interactions/FormLifecycle';

const EVENTS: readonly FormEvent[] = ['answer', 'ask', 'cancel', 'continue', 'detach', 'lifetimeEnd', 'delivered', 'deliveryFailed'];

/**
 * The whole table, written out: each phase's event and where it leads, `undefined` when the event
 * does not apply. `requesting` is the question sending: Ask is off, a continuation waits for it, and
 * Cancel still closes the form, since a steered send can outlast the user. `delivering` is an answer
 * already on its way, which Cancel cannot take back.
 */
const EXPECTED: Record<FormPhase, Partial<Record<FormEvent, string>>> = {
  attached: { answer: 'done', cancel: 'done', ask: 'awaiting', detach: 'detached', lifetimeEnd: 'done' },
  awaiting: { answer: 'delivering', ask: 'requesting', cancel: 'done', continue: 'attached', lifetimeEnd: 'done' },
  detached: { answer: 'delivering', ask: 'requesting', cancel: 'done', lifetimeEnd: 'done' },
  requesting: { cancel: 'done', delivered: 'awaiting', deliveryFailed: 'reopen', lifetimeEnd: 'done' },
  delivering: { delivered: 'done', deliveryFailed: 'reopen', lifetimeEnd: 'done' },
};

describe('form lifecycle table', () => {
  for (const phase of Object.keys(EXPECTED) as FormPhase[]) {
    it(`moves a ${phase} form only on the events that apply to it`, () => {
      for (const event of EVENTS) {
        expect(nextFormPhase(phase, event), `${phase} on ${event}`).toBe(EXPECTED[phase][event]);
      }
    });
  }

  it('lets only an attached form hold the session, since a waiting form needs the agent to act first', () => {
    expect((['attached', 'awaiting', 'detached', 'requesting', 'delivering'] as const).map(blocksSession)).toEqual([true, false, false, false, false]);
  });
});
