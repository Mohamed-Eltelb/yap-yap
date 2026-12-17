import { expect, it } from 'vitest';
import { DESKTOP_ASSISTANT_APPROVAL_MS, desktopAssistantApproval } from '../../electron/desktopAssistantApproval';

it('ties the action to one turn and an immutable one-use main-process token', () => {
  const approvals = desktopAssistantApproval<string>(() => 0);
  const old = approvals.issue('t1', 'windows-version');
  const token = approvals.issue('t2', 'system-drive-space');
  expect(approvals.consume('t1', old)).toBeUndefined();
  expect(approvals.consume('t2', old)).toBeUndefined();
  expect(approvals.consume('t2', { command: 'arbitrary' })).toBeUndefined();
  expect(approvals.consume('t2', token)).toBe('system-drive-space');
  expect(approvals.consume('t2', token)).toBeUndefined();
});

it('expires unapproved actions and clears them when the assistant closes', () => {
  let time = 0;
  const approvals = desktopAssistantApproval<string>(() => time);
  const old = approvals.issue('t1', 'windows-version');
  time = DESKTOP_ASSISTANT_APPROVAL_MS;
  expect(approvals.consume('t1', old)).toBeUndefined();
  const token = approvals.issue('t2', 'system-drive-space');
  approvals.clear();
  expect(approvals.consume('t2', token)).toBeUndefined();
});
