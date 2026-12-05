import { type App, setIcon, SuggestModal } from 'obsidian';

import type { PendingInteractionEntry } from '@/features/chat/pending/PendingInteractions';
import { formatRelativeTime } from '@/features/chat/utils/formatRelativeTime';
import { t } from '@/i18n/i18n';

const KIND_ICONS: Record<PendingInteractionEntry['kind'], string> = {
  approval: 'shield-alert',
  question: 'message-circle-question',
  form: 'clipboard-list',
};

/** Every request awaiting the user in any session, oldest first; choosing one goes to it. */
export class PendingInteractionsModal extends SuggestModal<PendingInteractionEntry> {
  constructor(
    app: App,
    private readonly entries: () => PendingInteractionEntry[],
    private readonly choose: (entry: PendingInteractionEntry) => void,
    private readonly now: () => number = Date.now,
  ) {
    super(app);
    this.setPlaceholder(t('chat.pending.placeholder'));
    this.emptyStateText = t('chat.pending.empty');
  }

  getSuggestions(query: string): PendingInteractionEntry[] {
    const needle = query.trim().toLowerCase();
    return this.entries().filter(entry => !needle
      || `${entry.sessionTitle} ${entry.label} ${t(`chat.pending.kind.${entry.kind}`)}`.toLowerCase().includes(needle));
  }

  renderSuggestion(entry: PendingInteractionEntry, el: HTMLElement): void {
    el.addClass('claudian-pending-suggestion');
    const labelEl = el.createDiv({ cls: 'claudian-pending-suggestion-label' });
    const kind = t(`chat.pending.kind.${entry.kind}`);
    setIcon(labelEl.createSpan({ cls: 'claudian-pending-suggestion-icon', attr: { 'aria-label': kind } }), KIND_ICONS[entry.kind]);
    labelEl.createSpan({ text: entry.label });
    el.createDiv({
      cls: 'claudian-pending-suggestion-meta',
      text: `${entry.sessionTitle} · ${formatRelativeTime(entry.since, this.now())}`,
    });
  }

  onChooseSuggestion(entry: PendingInteractionEntry): void {
    this.choose(entry);
  }
}
