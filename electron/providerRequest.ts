// Requests the page sends to AI providers through the main process, and can cancel.
const providerRequests = new WeakMap<Electron.WebContents, Map<string, AbortController>>();

export function cancelProviderRequest(sender: Electron.WebContents, requestId: string): void {
  providerRequests.get(sender)?.get(requestId)?.abort();
}

/** Null when the page cancelled it or is gone: Electron logs every rejected handler as an error, and this is not one. */
export async function runProviderRequest<T>(
  sender: Electron.WebContents,
  requestId: string | undefined,
  request: (signal?: AbortSignal) => Promise<T>,
  timeout?: AbortSignal,
): Promise<T | null> {
  if (typeof requestId !== 'string' || !requestId) return request(timeout);

  let requests = providerRequests.get(sender);
  if (!requests) {
    requests = new Map();
    providerRequests.set(sender, requests);
  }
  const controller = new AbortController();
  requests.set(requestId, controller);
  const abort = () => controller.abort();
  sender.once('destroyed', abort);
  try {
    return await request(timeout ? AbortSignal.any([controller.signal, timeout]) : controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return null;
    throw error;
  } finally {
    sender.removeListener('destroyed', abort);
    if (requests.get(requestId) === controller) requests.delete(requestId);
  }
}
