import { Notice } from 'obsidian';

import type { ProviderActionKind, ProviderApprovalInteractionRequest } from '@/core/execution';
import type { SessionToolAskFormArgs, SessionToolAskFormContinuation, SessionToolAskFormResult } from '@/core/session-tools/askFormSpec';
import { type AskFormSurface, createAskFormSurface } from '@/core/session-tools/AskFormSurface';
import { applyAskFormContinuation } from '@/core/session-tools/askFormUpdate';
import { TOOL_ASK_USER_QUESTION, TOOL_CLAUDIAN_ASK_USER_FORM } from '@/core/tools/toolNames';
import type { ApprovalDecision, AskUserAnswers, ToolCallInfo } from '@/core/types';
import { askOptionValue, parseAskUserQuestions, validateAskUserAnswers } from '@/features/chat/interactions/askUserQuestions';
import { blocksSession, type FormEvent, type FormLife, type LateFormAnswer, nextFormPhase } from '@/features/chat/interactions/FormLifecycle';
import { type AskFormHost, InlineA2UIForm, type InlineFormAction, type InlineFormView } from '@/features/chat/interactions/InlineA2UIForm';
import { type InlineActionPicker, type InlineAskQuestionConfig, InlineAskUserQuestion } from '@/features/chat/interactions/InlineAskUserQuestion';
import { QuestionInteractionState } from '@/features/chat/interactions/QuestionInteractionState';
import { setToolIcon } from '@/features/chat/rendering/tools/toolContentPrimitives';
import { t } from '@/i18n/i18n';

/** What the approval prompt shows; the answer is the selected option's value. */
export type ApprovalPromptRequest = Pick<
  ProviderApprovalInteractionRequest,
  'interactionId' | 'toolName' | 'description' | 'decisionReason' | 'blockedPath' | 'decisionOptions' | 'presentation'
>;

const ACTION_ICONS: Record<ProviderActionKind, string> = {
  command: 'terminal',
  'file-change': 'file-diff',
  network: 'globe',
  tool: 'plug',
  'terminal-input': 'keyboard',
  permissions: 'key-round',
};

export interface SessionInteractionsDeps {
  /** Element that receives the inline prompt. */
  getPromptParentEl(): HTMLElement | null;
  /** Optional element hidden for the lifetime of a visible prompt. */
  getSuppressedEl?(): HTMLElement | null;
  /** Returns a restoration callback bound to the presentation being suppressed. */
  onBeforeShow?(): (() => void) | void;
  /** A request became pending, or stopped pending however it ended. */
  onPendingChanged?(interactionId: string, pending: boolean): void;
  /** What forms need from the chat: its Markdown renderer (descriptions, vault embeds) and the vault's tags. */
  readonly formHost?: AskFormHost;
}

export interface PendingInteractionOption {
  readonly label: string;
  readonly value: string;
  readonly description?: string;
  /** What an approval option decides; absent for provider-specific options and questions. */
  readonly decision?: ApprovalDecision;
}

export interface PendingInteractionQuestion {
  readonly id?: string;
  readonly header: string;
  readonly question: string;
  readonly options: readonly PendingInteractionOption[];
  readonly multiSelect: boolean;
  /** Free-text answers are accepted. */
  readonly isOther: boolean;
  readonly isSecret: boolean;
}

/** A pending request as plain data, exactly as the prompt shows it. */
export interface PendingInteractionSnapshot {
  readonly interactionId: string;
  readonly kind: 'approval' | 'question' | 'form';
  readonly toolName?: string;
  readonly description?: string;
  readonly decisionReason?: string;
  readonly blockedPath?: string;
  readonly questions: readonly PendingInteractionQuestion[];
  /** When the request became pending, in ms since the epoch. */
  readonly since: number;
  /** One line that tells pending requests apart in a list. */
  readonly label: string;
  /** Present for `form`: the title and component count, since a form is answered only in its prompt. */
  readonly form?: { readonly title?: string; readonly componentCount: number };
}

interface AsyncQuestionDelivery {
  answer(tool: ToolCallInfo, answers: AskUserAnswers, signal: AbortSignal): Promise<void>;
  onChange(tool: ToolCallInfo): void;
}

/** What a pending prompt asks for; each kind carries only its own data. */
type PendingPromptKind =
  | { readonly kind: 'question' }
  | { readonly kind: 'async-question'; readonly asyncQuestion: { tool: ToolCallInfo; readonly abort: AbortController } }
  | { readonly kind: 'approval'; readonly approval: ApprovalPromptRequest }
  | { readonly kind: 'form' };

type QuestionPromptKind = Exclude<PendingPromptKind, { readonly kind: 'form' }>;
type FormPromptKind = Extract<PendingPromptKind, { readonly kind: 'form' }>;

type InlinePromptOptions = QuestionPromptKind & {
  readonly input: Record<string, unknown>;
  readonly signal?: AbortSignal;
  readonly config?: InlineAskQuestionConfig;
};

type QuestionPrompt = InlinePromptOptions & {
  readonly since: number;
  readonly state: QuestionInteractionState;
  readonly resolve: (answers: Record<string, string | string[]> | null) => void;
  readonly abort: () => void;
  inline: InlineAskUserQuestion | null;
};

/**
 * A form keeps its own surface (the answers so far), its stored form and its lifecycle; it shares
 * only the pending map and its hooks. `form` takes the data the answers became after each continuation.
 */
type FormPrompt = FormPromptKind & {
  readonly since: number;
  form: SessionToolAskFormArgs;
  surface: AskFormSurface;
  life: FormLife;
  /** The agent's latest reply to a continuation, shown in the form until the next continuation replaces it. */
  reply: string | undefined;
  inline: InlineA2UIForm | null;
};

type PendingPrompt = QuestionPrompt | FormPrompt;

/** Session-owned requests, answer drafts and delivery; widgets are optional presentation. */
export class SessionInteractions {
  private readonly pending = new Map<string, PendingPrompt>();
  private active = true;
  private asyncDelivery: AsyncQuestionDelivery | null = null;
  private readonly listeners = new Set<() => void>();
  /**
   * The one prompt the user sees; every other pending prompt stays mounted and hidden, so its draft
   * survives. Null exactly when nothing is pending. Presentation only: it never decides who is pending.
   */
  #focusedId: string | null = null;
  #pager: { readonly el: HTMLElement; readonly parent: HTMLElement; readonly position: HTMLElement } | null = null;
  /** The most recently shown prompt's restore; it belongs to the newest response being suppressed. */
  #restorePresentation: (() => void) | void = undefined;

  constructor(private readonly deps: SessionInteractionsDeps) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    listener();
    return () => this.listeners.delete(listener);
  }

  bindAsyncQuestions(delivery: AsyncQuestionDelivery): void {
    if (this.asyncDelivery) throw new Error('Async question delivery already bound');
    this.asyncDelivery = delivery;
  }

  updateAsyncQuestion(tool: ToolCallInfo): void {
    if (tool.name !== TOOL_ASK_USER_QUESTION || tool.input.replyMode !== 'user-message') return;
    const id = `async-question:${tool.id}`;
    const current = this.pending.get(id);
    const expired = tool.questionStatus === 'expired' || tool.status === 'error' || tool.status === 'blocked';
    if (current?.kind === 'async-question') {
      current.asyncQuestion.tool = tool;
      if (expired || tool.resolvedAnswers) this.dismiss(id);
      return;
    }
    if (expired || tool.resolvedAnswers || !Array.isArray(tool.input.questions) || !tool.input.questions.length) return;
    const delivery = this.asyncDelivery;
    if (!delivery) throw new Error('Async question delivery is not bound');
    const question = { tool, abort: new AbortController() };
    tool.questionStatus = 'pending';
    delivery.onChange(tool);
    void this.#showInline(id, {
      kind: 'async-question',
      asyncQuestion: question,
      input: tool.input,
      signal: question.abort.signal,
      config: {
        onSubmit: async answers => {
          if (question.abort.signal.aborted) throw new Error(t('chat.questions.expired'));
          await delivery.answer(question.tool, answers, question.abort.signal);
          if (!question.abort.signal.aborted) question.tool.resolvedAnswers = answers;
        },
      },
    });
  }

  /** Stop withdraws submitted answers; questions still waiting for input remain open. */
  cancelAsyncSubmissions(): void {
    for (const [id, entry] of this.pending) {
      if (entry.kind === 'async-question' && entry.state.submitting) this.dismiss(id);
    }
  }

  expireAsyncQuestions(): void {
    for (const [id, entry] of this.pending) {
      if (entry.kind === 'async-question') this.dismiss(id);
    }
  }

  /** Resolves with the selected option's value, or null when the prompt is dismissed. */
  async requestApproval(request: ApprovalPromptRequest, signal?: AbortSignal): Promise<string | null> {
    const picker = request.presentation === 'action-picker';
    const actionPicker: InlineActionPicker | undefined = picker ? {
      icon: 'shield-x',
      chooseHint: t('chat.approval.review.approveHint'),
      rowFor: value => {
        const action = request.decisionOptions.find(option => option.value === value)?.action;
        return action && { icon: ACTION_ICONS[action.kind], subject: action.subject, location: action.location };
      },
    } : undefined;
    const result = await this.#showInline(request.interactionId, {
      kind: 'approval',
      approval: request,
      input: { questions: [{
        isOther: false,
        isSecret: false,
        options: request.decisionOptions.map(option => ({
          description: option.description ?? '',
          label: option.label,
          value: option.value,
        })),
        question: picker ? request.description : t('chat.approval.question'),
      }] },
      signal,
      config: {
        immediateSelect: true, showCustomInput: false, actionPicker,
        title: picker ? t('chat.approval.review.pickerTitle') : t('chat.approval.title'),
      },
    });

    if (!result) return null;
    const selected = Object.values(result)[0];
    const selectedValue = Array.isArray(selected) ? selected[0] : selected;
    if (typeof selectedValue !== 'string') {
      new Notice(t('chat.approval.unexpectedSelection', { value: String(selectedValue) }));
      return null;
    }
    return selectedValue;
  }

  askUserQuestion(
    interactionId: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
    config?: InlineAskQuestionConfig,
  ): Promise<Record<string, string | string[]> | null> {
    return this.#showInline(interactionId, { kind: 'question', input, signal, config });
  }

  /**
   * Resolves when the user submits or cancels, when the signal aborts or the prompt is dismissed, or
   * with a request when the user asks the agent (`allowRequests`). With `late`, the harness cancelling
   * the call detaches the form instead: it resolves cancelled now, stays open, and sends the user's
   * answer or request through `late`.
   */
  askForm(interactionId: string, form: SessionToolAskFormArgs, signal?: AbortSignal, late?: LateFormAnswer): Promise<SessionToolAskFormResult> {
    if (signal?.aborted || late?.nativeCancel.aborted) return Promise.resolve({ status: 'cancelled' });
    if (this.pending.has(interactionId)) return Promise.reject(new Error(`Duplicate inline interaction: ${interactionId}`));
    const surface = createAskFormSurface(form);
    if (!surface.ok) return Promise.reject(new Error(surface.error));
    return new Promise(resolve => {
      const entry: FormPrompt = {
        kind: 'form', since: Date.now(), form: structuredClone(form), surface: surface.form, reply: undefined, inline: null,
        // A placeholder until #attach gives the call its life; the entry is registered only after that.
        life: { phase: 'attached', late, resolve, release: () => undefined },
      };
      this.#register(interactionId, entry);
      this.#attach(interactionId, entry, signal, late, resolve);
    });
  }

  /**
   * The agent continues a form it asked the user about, by its formId. The form re-attaches to this
   * call with the update applied to the user's current answers, and blocks again like `askForm`.
   * Rejects, and changes nothing, when the form is not waiting for a continuation or the update is refused.
   */
  continueForm(call: SessionToolAskFormContinuation, signal?: AbortSignal, late?: LateFormAnswer): Promise<SessionToolAskFormResult> {
    const entry = this.pending.get(call.formId);
    if (entry?.kind !== 'form' || nextFormPhase(entry.life.phase, 'continue') === undefined) {
      return Promise.reject(new Error(notContinuable(call.formId, entry)));
    }
    if (signal?.aborted || late?.nativeCancel.aborted) return Promise.resolve({ status: 'cancelled' });
    const applied = applyAskFormContinuation(entry.form, call.input, entry.surface.values());
    if (!applied.ok) return Promise.reject(new Error(applied.error));
    const surface = createAskFormSurface(applied.args);
    if (!surface.ok) return Promise.reject(new Error(surface.error));
    return new Promise(resolve => {
      entry.life.release();
      entry.inline?.disposePresentation();
      entry.inline = null;
      entry.surface.dispose();
      entry.surface = surface.form;
      entry.form = applied.args;
      entry.reply = applied.reply;
      this.#attach(call.formId, entry, signal, late, resolve);
      this.#publish();
    });
  }

  /** Every pending request, whatever its state: what asks for the user's attention. */
  get pendingCount(): number { return this.pending.size; }

  /** Escape for the shown prompt when keyboard focus is in it; the view's keymap calls this before its own Escape. */
  handleEscape(): boolean {
    const entry = this.#focusedId === null ? undefined : this.pending.get(this.#focusedId);
    return entry?.inline?.handleEscape() ?? false;
  }

  /**
   * Requests the session must wait for before it carries on. A form the harness gave up on is
   * waiting for the user to send it later, so it holds nothing.
   */
  get blockingCount(): number {
    let count = 0;
    for (const entry of this.pending.values()) if (!isWaitingForLaterSend(entry)) count += 1;
    return count;
  }

  /** Shows the request and moves keyboard focus into it; ignored once it is no longer pending. */
  focus(interactionId: string): void {
    if (!this.pending.has(interactionId)) return;
    this.#select(interactionId);
    this.pending.get(interactionId)?.inline?.focus();
  }

  /** Pending requests in arrival order, including ones no presentation shows. */
  listPending(): PendingInteractionSnapshot[] {
    return [...this.pending].map(([interactionId, entry]) => snapshotPending(interactionId, entry));
  }

  /**
   * Answers a pending request as its prompt would. Rejects answers the prompt could not submit; an
   * async question resolves only after its answer is delivered and rejects when delivery fails.
   */
  async answer(interactionId: string, answers: AskUserAnswers): Promise<void> {
    const entry = this.pending.get(interactionId);
    if (entry?.kind === 'form') {
      throw new Error(`Interaction "${interactionId}" is a form and can only be answered in its prompt`);
    }
    if (!entry?.state.acceptsAnswer) {
      throw new Error(`Interaction "${interactionId}" is not awaiting an answer`);
    }
    const error = validateAskUserAnswers(parseAskUserQuestions(entry.input), answers, entry.config?.showCustomInput !== false);
    if (error) throw new Error(error);
    const result = structuredClone(answers);
    const submit = entry.config?.onSubmit;
    if (submit) {
      entry.state.beginSubmit();
      entry.state.onChange?.();
      try {
        await submit(result);
      } catch (submitError) {
        if (entry.state.failSubmit(submitError instanceof Error ? submitError.message : t('chat.questions.sendFailed'))) {
          entry.state.onChange?.();
        }
        throw submitError;
      }
    }
    this.#finish(interactionId, entry, result);
  }

  setActive(active: boolean): void {
    this.active = active;
    for (const [id, entry] of this.pending) this.#mount(id, entry);
    this.#syncFocus();
    this.#syncSuppression();
  }

  detachPresentation(): void {
    for (const entry of this.pending.values()) {
      entry.inline?.disposePresentation();
      entry.inline = null;
    }
    this.#restorePresentation = undefined;
    this.#syncFocus();
    this.#syncSuppression();
  }

  dismiss(interactionId: string): void {
    const entry = this.pending.get(interactionId);
    if (entry?.kind === 'form') this.#finishForm(interactionId, entry, { status: 'cancelled' });
    else if (entry) this.#finish(interactionId, entry, null);
  }

  dismissAll(): void {
    for (const id of this.pending.keys()) this.dismiss(id);
  }

  #showInline(
    interactionId: string,
    options: InlinePromptOptions,
  ): Promise<Record<string, string | string[]> | null> {
    const { signal } = options;
    if (signal?.aborted) return Promise.resolve(null);
    if (this.pending.has(interactionId)) return Promise.reject(new Error(`Duplicate inline interaction: ${interactionId}`));
    const input = structuredClone(options.input);
    return new Promise(resolve => {
      const entry: QuestionPrompt = {
        ...options, input, since: Date.now(), state: new QuestionInteractionState(), resolve,
        abort: () => this.#finish(interactionId, entry, null), inline: null,
      };
      entry.state.onChange = () => entry.inline?.refresh();
      this.#register(interactionId, entry);
      signal?.addEventListener('abort', entry.abort, { once: true });
      this.#mount(interactionId, entry);
    });
  }

  #mount(id: string, entry: PendingPrompt): void {
    if (entry.inline || (entry.kind !== 'form' && entry.state.resolved)) return;
    const parent = this.deps.getPromptParentEl();
    if (!parent) return;
    this.#restorePresentation = this.deps.onBeforeShow?.();
    const inline = entry.kind === 'form'
      ? new InlineA2UIForm(parent, entry.form, entry.surface, action => this.#answerForm(id, entry, action), formView(entry), this.deps.formHost)
      : new InlineAskUserQuestion(parent, entry.input,
        result => this.#finish(id, entry, result), undefined,
        { ...entry.config, state: entry.state, ...(entry.kind === 'approval' && !entry.config?.actionPicker ? { headerEl: createApprovalHeader(parent, entry.approval) } : {}) });
    entry.inline = inline;
    try {
      inline.render();
      this.#syncFocus();
      this.#syncSuppression();
    } catch {
      inline.disposePresentation();
      entry.inline = null;
      this.#syncFocus();
      this.#syncSuppression();
    }
  }

  /** The request is pending from here on; the first one pending is the one the user sees. */
  #register(id: string, entry: PendingPrompt): void {
    this.pending.set(id, entry);
    this.#focusedId ??= id;
    this.#publish();
    this.deps.onPendingChanged?.(id, true);
  }

  /**
   * Takes the request out of the pending map. When it was the one shown, the next remaining request
   * in arrival order is shown instead (the nearest earlier one when it was last). Returns whether
   * keyboard focus was inside it, so the caller can hand focus to the successor once it is disposed.
   */
  #withdraw(id: string, entry: PendingPrompt): boolean {
    const hadFocus = entry.inline?.hasFocus() ?? false;
    const ids = [...this.pending.keys()];
    this.pending.delete(id);
    if (this.#focusedId !== id) return false;
    this.#focusedId = ids[ids.indexOf(id) + 1] ?? ids[ids.indexOf(id) - 1] ?? null;
    return hadFocus;
  }

  #select(id: string): void {
    if (this.#focusedId === id) return;
    this.#focusedId = id;
    this.#syncFocus();
  }

  #step(offset: 1 | -1): void {
    const ids = [...this.pending.keys()];
    const index = this.#focusedId === null ? -1 : ids.indexOf(this.#focusedId);
    if (index < 0) return;
    this.#select(ids[(index + offset + ids.length) % ids.length]);
  }

  /** Shows only the focused prompt (while the session's presentation is active) and keeps the pager in step. */
  #syncFocus(): void {
    for (const [id, entry] of this.pending) entry.inline?.setVisible(this.active && id === this.#focusedId);
    this.#renderPager();
  }

  /** After the withdrawn request's widget is gone: show its successor, with keyboard focus when the widget had it. */
  #afterWithdraw(hadFocus: boolean): void {
    this.#syncFocus();
    if (hadFocus && this.#focusedId !== null) this.pending.get(this.#focusedId)?.inline?.focus();
  }

  /** The pager sits above the focused prompt, only while two or more are pending, and its buttons persist across steps to keep keyboard focus. */
  #renderPager(): void {
    const ids = [...this.pending.keys()];
    const shown = this.#focusedId === null ? null : this.pending.get(this.#focusedId)?.inline?.element ?? null;
    const parent = shown?.parentElement ?? null;
    if (!this.active || ids.length < 2 || !shown || !parent) {
      this.#pager?.el.remove();
      this.#pager = null;
      return;
    }
    if (this.#pager?.parent !== parent) {
      this.#pager?.el.remove();
      const el = parent.createDiv({ cls: 'claudian-pending-pager', attr: { role: 'group', 'aria-label': t('chat.pending.pagerLabel') } });
      const button = (glyph: string, label: string, offset: 1 | -1) => {
        const buttonEl = el.createEl('button', { cls: 'claudian-pending-pager-button', text: glyph, attr: { type: 'button', 'aria-label': label } });
        buttonEl.addEventListener('click', () => this.#step(offset));
      };
      button('◀', t('chat.pending.previous'), -1);
      const position = el.createSpan({ cls: 'claudian-pending-pager-position', attr: { 'aria-live': 'polite' } });
      button('▶', t('chat.pending.next'), 1);
      this.#pager = { el, parent, position };
    }
    const { el, position } = this.#pager;
    if (el.nextElementSibling !== shown) shown.before(el);
    position.setText(t('chat.pending.position', { current: String(ids.indexOf(this.#focusedId!) + 1), total: String(ids.length) }));
  }

  #finish(id: string, entry: QuestionPrompt, result: Record<string, string | string[]> | null): void {
    if (this.pending.get(id) !== entry) return;
    const hadFocus = this.#withdraw(id, entry);
    entry.state.resolve();
    entry.state.onChange = undefined;
    entry.signal?.removeEventListener('abort', entry.abort);
    entry.inline?.disposePresentation();
    entry.inline = null;
    if (entry.kind === 'async-question') {
      const { tool, abort } = entry.asyncQuestion;
      abort.abort();
      tool.questionStatus = tool.resolvedAnswers ? undefined : 'expired';
      this.asyncDelivery?.onChange(tool);
    }
    this.#afterWithdraw(hadFocus);
    this.#publish();
    this.deps.onPendingChanged?.(id, false);
    this.#syncSuppression();
    if (this.pending.size === 0) this.#restorePresentation?.();
    entry.resolve(result);
  }

  #finishForm(id: string, entry: FormPrompt, result: SessionToolAskFormResult): void {
    if (this.pending.get(id) !== entry) return;
    const hadFocus = this.#withdraw(id, entry);
    const { life } = entry;
    life.release();
    entry.inline?.disposePresentation();
    entry.inline = null;
    entry.surface.dispose();
    this.#afterWithdraw(hadFocus);
    this.#publish();
    this.deps.onPendingChanged?.(id, false);
    this.#syncSuppression();
    if (this.pending.size === 0) this.#restorePresentation?.();
    if (life.phase === 'attached') life.resolve(result);
  }

  /** The form waits on a call: the call's abort cancels it, and the harness giving up on the call detaches it. */
  #attach(
    id: string,
    entry: FormPrompt,
    signal: AbortSignal | undefined,
    late: LateFormAnswer | undefined,
    resolve: (result: SessionToolAskFormResult) => void,
  ): void {
    const onAbort = () => {
      // Stop and the harness's timeout both abort the merged signal; only the native cause detaches.
      if (late?.nativeCancel.aborted) this.#detachForm(id, entry);
      else this.#finishForm(id, entry, { status: 'cancelled' });
    };
    const onNativeCancel = () => this.#detachForm(id, entry);
    entry.life = {
      phase: 'attached', late, resolve,
      release: () => {
        signal?.removeEventListener('abort', onAbort);
        late?.nativeCancel.removeEventListener('abort', onNativeCancel);
      },
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    late?.nativeCancel.addEventListener('abort', onNativeCancel, { once: true });
    this.#mount(id, entry);
  }

  /** The form waits with no call: the session's lifetime ends it, and it holds nothing. */
  #waitLater(id: string, entry: FormPrompt, late: LateFormAnswer, phase: 'awaiting' | 'detached'): void {
    const end = () => this.#finishForm(id, entry, { status: 'cancelled' });
    late.lifetime.addEventListener('abort', end, { once: true });
    entry.life = { phase, late, release: () => late.lifetime.removeEventListener('abort', end) };
  }

  /** The harness gave up on the call: end the call, keep the form, and wait for the user to send it later. */
  #detachForm(id: string, entry: FormPrompt): void {
    const { life } = entry;
    if (this.pending.get(id) !== entry || life.phase !== 'attached' || !life.late) return;
    const { late, resolve } = life;
    life.release();
    this.#waitLater(id, entry, late, 'detached');
    // It no longer blocks the session, which listeners must hear even though the pending set is unchanged.
    this.#publish();
    resolve({ status: 'cancelled' });
    if (late.lifetime.aborted) return this.#finishForm(id, entry, { status: 'cancelled' });
    this.#remount(id, entry);
  }

  #remount(id: string, entry: FormPrompt): void {
    entry.inline?.disposePresentation();
    entry.inline = null;
    this.#mount(id, entry);
  }

  /** What the form's own controls do, through the lifecycle table: an action its phase does not take is ignored. */
  #answerForm(id: string, entry: FormPrompt, action: InlineFormAction): void {
    const event: FormEvent = action.status === 'asked' ? 'ask' : action.status === 'cancelled' ? 'cancel' : 'answer';
    const next = nextFormPhase(entry.life.phase, event);
    if (next === undefined) return;
    if (action.status === 'asked') return this.#ask(id, entry, action.request);
    if (action.status === 'cancelled') return this.#finishForm(id, entry, { status: 'cancelled' });
    if (next === 'done') return this.#finishForm(id, entry, { status: 'submitted', values: action.values });
    this.#deliver(id, entry, action.values);
  }

  /** Sends the user's answer as a message. The form closes once it is sent; when the send fails, the form reopens in the phase the send began from. */
  #deliver(id: string, entry: FormPrompt, values: Readonly<Record<string, unknown>>): void {
    const { life } = entry;
    if (life.phase !== 'awaiting' && life.phase !== 'detached') return;
    entry.life = { ...life, phase: 'delivering', reopen: life.phase };
    const { title } = entry.form;
    life.late.send({ kind: 'answer', ...(title !== undefined ? { title } : {}), values }).then(
      () => this.#finishForm(id, entry, { status: 'submitted', values }),
      (error: unknown) => {
        if (this.pending.get(id) === entry && entry.life.phase === 'delivering') {
          entry.life = { phase: entry.life.reopen, late: entry.life.late, release: entry.life.release };
        }
        new Notice(t('chat.form.sendFailed', { error: error instanceof Error ? error.message : String(error) }));
      },
    );
  }

  /**
   * A question for the agent. An attached call returns it and the form waits for a continuation; a
   * waiting or detached form sends it as a message, and a detached form then waits for the continuation.
   */
  #ask(id: string, entry: FormPrompt, request: string): void {
    if (entry.form.allowRequests !== true) return;
    const { life } = entry;
    if (life.phase === 'attached') {
      if (!life.late) return;
      const { late, resolve } = life;
      life.release();
      if (late.lifetime.aborted) return this.#finishForm(id, entry, { status: 'cancelled' });
      this.#waitLater(id, entry, late, 'awaiting');
      this.#publish();
      resolve({ status: 'request', formId: id, request, values: entry.surface.values() });
      entry.inline?.clearRequest();
      this.#syncNote(entry);
      return;
    }
    const { title } = entry.form;
    life.late.send({ kind: 'request', formId: id, ...(title !== undefined ? { title } : {}), request, values: entry.surface.values() }).then(
      () => {
        if (this.pending.get(id) !== entry) return;
        if (entry.life.phase === 'detached') entry.life = { ...entry.life, phase: 'awaiting' };
        entry.inline?.clearRequest();
        this.#syncNote(entry);
      },
      (error: unknown) => new Notice(t('chat.form.askFailed', { error: error instanceof Error ? error.message : String(error) })),
    );
  }

  #syncNote(entry: FormPrompt): void {
    entry.inline?.setNote(formNote(entry.life.phase));
  }

  #publish(): void {
    for (const listener of this.listeners) listener();
  }

  #syncSuppression(): void {
    const el = this.deps.getSuppressedEl?.();
    if (!el) return;
    if (this.active && [...this.pending.values()].some(entry => entry.inline !== null)) el.addClass('claudian-hidden');
    else el.removeClass('claudian-hidden');
  }
}

function createApprovalHeader(parentEl: HTMLElement, request: ApprovalPromptRequest): HTMLElement {
  const { toolName } = request;
  const headerEl = parentEl.createDiv({ cls: 'claudian-ask-approval-info' });
  headerEl.remove();

  const toolEl = headerEl.createDiv({ cls: 'claudian-ask-approval-tool' });
  const iconEl = toolEl.createSpan({ cls: 'claudian-ask-approval-icon' });
  iconEl.setAttribute('aria-hidden', 'true');
  setToolIcon(iconEl, toolName);
  toolEl.createSpan({ cls: 'claudian-ask-approval-tool-name', text: toolName });

  if (request.decisionReason) {
    headerEl.createDiv({ cls: 'claudian-ask-approval-reason', text: request.decisionReason });
  }
  if (request.blockedPath) {
    headerEl.createDiv({ cls: 'claudian-ask-approval-blocked-path', text: request.blockedPath });
  }

  const descriptionEl = headerEl.createDiv({
    cls: 'claudian-ask-approval-desc',
    text: request.description,
  });
  descriptionEl.setAttribute('aria-label', t('chat.approval.details', { tool: toolName }));
  descriptionEl.setAttribute('role', 'region');
  descriptionEl.setAttribute('tabindex', '0');
  descriptionEl.addEventListener('keydown', (event) => {
    if (
      event.key === 'ArrowDown'
      || event.key === 'ArrowUp'
      || event.key === 'Enter'
    ) {
      event.stopPropagation();
    }
  });

  return headerEl;
}

const LABEL_MAX_LENGTH = 80;

/** A single line of at most `LABEL_MAX_LENGTH` characters. */
function shortLabel(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= LABEL_MAX_LENGTH ? line : `${line.slice(0, LABEL_MAX_LENGTH - 1).trimEnd()}…`;
}

function formLabel(form: SessionToolAskFormArgs): string {
  const intro = form.components.find(component => component.component === 'Text' && typeof component.text === 'string')?.text;
  return shortLabel(form.title ?? (typeof intro === 'string' ? intro : '')) || t('chat.form.title');
}

function isWaitingForLaterSend(entry: PendingPrompt): boolean {
  return entry.kind === 'form' && !blocksSession(entry.life.phase);
}

/** The note under a form's title: how its answer will go, from its phase. */
function formNote(phase: FormLife['phase']): string | undefined {
  if (phase === 'attached') return undefined;
  return phase === 'awaiting' ? t('chat.form.awaitingNote') : t('chat.form.detachedNote');
}

function formView(entry: FormPrompt): InlineFormView {
  return {
    note: formNote(entry.life.phase),
    ...(entry.reply !== undefined ? { reply: entry.reply } : {}),
    canAsk: entry.form.allowRequests === true && entry.life.late !== undefined,
  };
}

/** Why a continuation cannot reach a form. It is model-facing, so it names the way out. */
function notContinuable(formId: string, entry: PendingPrompt | undefined): string {
  const newForm = `To ask a new form, call ${TOOL_CLAUDIAN_ASK_USER_FORM} with components.`;
  if (entry?.kind !== 'form') {
    return `No open form "${formId}". It may already be submitted or cancelled, and then its answer arrives as <form_response>. ${newForm}`;
  }
  const why = entry.life.phase === 'attached' ? 'the user is still answering it' : 'its answer is waiting to be sent or is being sent';
  return `Form "${formId}" is not waiting for a continuation: ${why}. ${newForm}`;
}

function snapshotPending(interactionId: string, entry: PendingPrompt): PendingInteractionSnapshot {
  const { since } = entry;
  if (entry.kind === 'form') {
    const { title } = entry.form;
    return {
      interactionId, kind: 'form', questions: [], since, label: formLabel(entry.form),
      form: { ...(title !== undefined ? { title } : {}), componentCount: entry.form.components.length },
    };
  }
  const approval = entry.kind === 'approval' ? entry.approval : undefined;
  const questions = parseAskUserQuestions(entry.input).map((question): PendingInteractionQuestion => ({
    ...(question.id !== undefined ? { id: question.id } : {}),
    header: question.header,
    question: question.question,
    options: question.options.map((option): PendingInteractionOption => {
      const value = askOptionValue(option);
      const decision = approval?.decisionOptions.find(candidate => candidate.value === value)?.decision;
      return { label: option.label, value, description: option.description, ...(decision ? { decision } : {}) };
    }),
    multiSelect: question.multiSelect,
    isOther: question.isOther === true && entry.config?.showCustomInput !== false,
    isSecret: question.isSecret === true,
  }));
  if (!approval) return { interactionId, kind: 'question', questions, since, label: shortLabel(questions[0]?.question ?? '') || t('chat.questions.title') };
  return {
    interactionId,
    kind: 'approval',
    toolName: approval.toolName,
    description: approval.description,
    since,
    label: shortLabel(`${approval.toolName}: ${approval.description}`),
    ...(approval.decisionReason ? { decisionReason: approval.decisionReason } : {}),
    ...(approval.blockedPath ? { blockedPath: approval.blockedPath } : {}),
    questions,
  };
}
