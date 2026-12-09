import type {
  SessionToolAskFormCall,
  SessionToolAskFormResult,
  SessionToolDestinations,
  SessionToolListDestinationsArgs,
  SessionToolReadSessionArgs,
  SessionToolReadSessionResult,
  SessionToolSendMessageArgs,
  SessionToolSendMessageResult,
} from '../session-tools/sessionToolSpecs';
import type { ProviderToolPolicy } from './ProviderExecutionRequest';

/**
 * Feature-owned session tools, bound to the calling main chat session.
 *
 * The port is opaque: it exposes no conversation identity. Its presence on a
 * session configuration is what makes the session a main chat. Each call takes
 * decoded arguments and the signal of the run that owns the native call. Rejections carry
 * model-facing messages.
 */
export interface ProviderSessionToolPort {
  list(args: SessionToolListDestinationsArgs, signal: AbortSignal): Promise<SessionToolDestinations>;
  send(args: SessionToolSendMessageArgs, signal: AbortSignal): Promise<SessionToolSendMessageResult>;
  read(args: SessionToolReadSessionArgs, signal: AbortSignal): Promise<SessionToolReadSessionResult>;
  /**
   * Blocks until the user submits, cancels or asks the agent (`request`), or the signal aborts. A
   * call without components continues the open form named by its formId. `nativeCancel` is the part
   * of `signal` that is the harness giving up on the call; the form then stays open and delivers the
   * answer or a request as a new user message. Any other abort of `signal` cancels the form.
   */
  askForm(args: SessionToolAskFormCall, signal: AbortSignal, nativeCancel?: AbortSignal): Promise<SessionToolAskFormResult>;
}

/** Session tools are callable only under the default request policy, whatever the native approval mode. */
export function isSessionToolPolicyAllowed(policy: ProviderToolPolicy | undefined): boolean {
  return policy?.kind === 'provider-default';
}
