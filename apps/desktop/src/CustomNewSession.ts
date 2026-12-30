// [custom] A session made in this window starts with Opus 5.6 at medium effort, instead of the account's defaults.
// The service makes sessions without either, so they are set by a request of their own right after.
import type { Effort, NativeCapabilities } from '@cc-desk-tunnel/protocol';
import type { ProxyClient } from './client.ts';

export const NEW_SESSION_MODEL = 'claude-opus-5-6';
export const NEW_SESSION_EFFORT: Effort = 'medium';

// The model as the account's list names it ("opus" while that is Opus 5.6), so that the model menu shows it chosen;
// its full ID where the list is not known or lacks it. The "default" entry is passed over: it follows the account.
export function newSessionModel(models: NativeCapabilities['models'] | undefined) {
  return (
    models?.find((row) => row.value !== 'default' && row.resolvedModel === NEW_SESSION_MODEL)
      ?.value ?? NEW_SESSION_MODEL
  );
}

// Never throws: the session is there already, and works with the account's defaults. `failed` hears why.
export async function setUpNewSession(
  client: ProxyClient,
  sessionId: string | undefined,
  failed: (error: unknown) => void,
) {
  const session = client.state.sessions.find((item) => item.id === sessionId);
  if (!session) return;
  try {
    await client.request({
      type: 'session.configure',
      sessionId: session.id,
      permissionMode: session.permissionMode,
      model: newSessionModel(client.state.capabilities?.models),
      effort: NEW_SESSION_EFFORT,
    });
  } catch (error) {
    failed(error);
  }
}
