import { type App, type Command, Notice } from 'obsidian';

import type { PendingInteractionSnapshot, SessionInteractions } from '@/features/chat/interactions/SessionInteractions';
import { PendingInteractionsModal } from '@/features/chat/pending/PendingInteractionsModal';
import { t } from '@/i18n/i18n';

/** One pending request of one session, as the cross-session list shows it. */
export interface PendingInteractionEntry {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly interactionId: string;
  readonly kind: PendingInteractionSnapshot['kind'];
  readonly label: string;
  /** When the request became pending, in ms since the epoch. */
  readonly since: number;
}

/** What the list reads of a session; the session pool's runtimes satisfy it. */
export interface PendingInteractionsSession {
  readonly conversationId: string | null;
  readonly peekModel: { readonly inlinePrompts: Pick<SessionInteractions, 'listPending' | 'focus'> } | null;
}

export interface PendingInteractionsDeps {
  readonly app: App;
  readonly sessions: {
    getAll(): readonly PendingInteractionsSession[];
    get(conversationId: string): PendingInteractionsSession | null;
  };
  titleOf(sessionId: string): string;
  /** Shows the session where the user will see it, with the chat focused. */
  reveal(sessionId: string): Promise<void>;
}

/**
 * Every pending request of every session that has a conversation to go to, oldest first. Derived from
 * the sessions' own interaction stores on each call; nothing is kept.
 */
export class PendingInteractions {
  #statusEl: HTMLElement | null = null;

  constructor(private readonly deps: PendingInteractionsDeps) {}

  list(): PendingInteractionEntry[] {
    const entries: PendingInteractionEntry[] = [];
    for (const runtime of this.deps.sessions.getAll()) {
      const sessionId = runtime.conversationId;
      const prompts = runtime.peekModel?.inlinePrompts;
      if (!sessionId || !prompts) continue;
      const sessionTitle = this.deps.titleOf(sessionId);
      for (const { interactionId, kind, label, since } of prompts.listPending()) {
        entries.push({ sessionId, sessionTitle, interactionId, kind, label, since });
      }
    }
    return entries.sort((a, b) => a.since - b.since);
  }

  open(): void {
    new PendingInteractionsModal(this.deps.app, () => this.list(), entry => {
      void this.choose(entry).catch(error => new Notice(error instanceof Error ? error.message : String(error)));
    }).open();
  }

  /** Shows the request's session, then brings the request itself to the front of it. */
  async choose(entry: PendingInteractionEntry): Promise<void> {
    await this.deps.reveal(entry.sessionId);
    this.deps.sessions.get(entry.sessionId)?.peekModel?.inlinePrompts.focus(entry.interactionId);
  }

  createCommand(): Command {
    return { id: 'show-pending-interactions', name: t('chat.pending.command'), callback: () => this.open() };
  }

  /** The status bar item counts every pending request and opens the list; hidden at zero. */
  mountStatusItem(el: HTMLElement): void {
    this.#statusEl = el;
    el.addClass('claudian-pending-status');
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.addEventListener('click', () => this.open());
    el.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      this.open();
    });
    this.refresh();
  }

  /** Call when any session's pending requests change. */
  refresh(): void {
    const el = this.#statusEl;
    if (!el) return;
    const count = this.list().length;
    el.toggleClass('claudian-hidden', count === 0);
    el.setText(t('chat.pending.statusBar', { count }));
    el.setAttribute('aria-label', t('chat.pending.statusBarLabel', { count }));
  }
}
