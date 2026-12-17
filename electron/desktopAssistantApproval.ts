import { randomUUID } from 'node:crypto';

export const DESKTOP_ASSISTANT_APPROVAL_MS = 18_000;

/** Never expose or accept a command body via renderer IPC. A grant names one server-held action. */
export function desktopAssistantApproval<T>(now: () => number = () => performance.now()) {
  let pending: { id: string; token: string; expires: number; action: T } | undefined;
  return {
    issue(id: string, action: T): string {
      const token = randomUUID();
      pending = { id, token, action, expires: now() + DESKTOP_ASSISTANT_APPROVAL_MS };
      return token;
    },
    consume(id: string, token: unknown): T | undefined {
      if (pending && now() >= pending.expires) pending = undefined;
      if (!pending || id !== pending.id || token !== pending.token) return undefined;
      const action = pending.action;
      pending = undefined;
      return action;
    },
    clear(): void { pending = undefined; },
  };
}
