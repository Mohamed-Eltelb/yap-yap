// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { COPIED_MS, DictationHud, type HudState } from '../components/DictationHud';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderAnswer(onCopyResult = vi.fn(), rewritePaste?: 'not-sent') {
  const noop = vi.fn();
  return render(
    <DictationHud hud={{ status: 'result', mode: 'ask', levels: [], rewritePaste, questionText: 'What time is it?', resultText: 'It is **noon**.' }}
      onStop={noop} onCancel={noop} onPause={noop} onResume={noop} onUndo={noop} onRetry={noop}
      onSelectTarget={noop} onEditTargets={noop} onCopyResult={onCopyResult} onDismissResult={noop} />,
  );
}

it('does not take focus from the destination when a transform is chosen', () => {
  const onApplyTransform = vi.fn();
  const { getByRole } = render(
    <DictationHud
      hud={{ status: 'transform-picker', mode: 'dictate', levels: [], transformChoices: [{ id: 'polish', name: 'Polish' }] }}
      onStop={vi.fn()} onCancel={vi.fn()} onPause={vi.fn()} onResume={vi.fn()} onUndo={vi.fn()} onRetry={vi.fn()}
      onSelectTarget={vi.fn()} onEditTargets={vi.fn()} onCopyResult={vi.fn()} onDismissResult={vi.fn()}
      onApplyTransform={onApplyTransform}
    />,
  );
  const polish = getByRole('button', { name: 'Polish' });
  expect(fireEvent.mouseDown(polish)).toBe(false);
  fireEvent.click(polish);
  expect(onApplyTransform).toHaveBeenCalledWith('polish');
});

it('does not take focus from the destination when Finish is pressed', () => {
  const onStop = vi.fn();
  const { getByRole } = render(
    <DictationHud
      hud={{ status: 'recording', mode: 'dictate', levels: Array(20).fill(0.2) }}
      onStop={onStop} onCancel={vi.fn()} onPause={vi.fn()} onResume={vi.fn()} onUndo={vi.fn()} onRetry={vi.fn()}
      onSelectTarget={vi.fn()} onEditTargets={vi.fn()} onCopyResult={vi.fn()} onDismissResult={vi.fn()}
    />,
  );
  const finish = getByRole('button', { name: 'Finish recording' });
  expect(fireEvent.mouseDown(finish)).toBe(false);
  fireEvent.click(finish);
  expect(onStop).toHaveBeenCalledOnce();
});

it('shows a check mark on the answer copy button after copying, then goes back', () => {
  const onCopyResult = vi.fn();
  const { getByRole } = renderAnswer(onCopyResult);
  const button = getByRole('button', { name: 'Copy answer' });
  fireEvent.click(button);
  expect(onCopyResult).toHaveBeenCalledWith('It is noon.');
  expect(getByRole('button', { name: 'Copied' })).toBe(button);
  expect(button.querySelector('.lucide-check')).not.toBeNull();
  act(() => { vi.advanceTimersByTime(COPIED_MS); });
  expect(getByRole('button', { name: 'Copy answer' })).toBe(button);
  expect(button.querySelector('.lucide-copy')).not.toBeNull();
});

it('marks only the copy button that was clicked', () => {
  const { getByRole } = renderAnswer();
  fireEvent.click(getByRole('button', { name: 'Copy question' }));
  expect(getByRole('button', { name: 'Copy answer' })).toBeTruthy();
  expect(getByRole('button', { name: 'Copied' })).toBeTruthy();
});

it('shows failed paste feedback and copies the rewrite verbatim', () => {
  const onCopyResult = vi.fn();
  const { getByRole } = renderAnswer(onCopyResult, 'not-sent');

  expect(getByRole('status').textContent).toContain('The rewrite could not be pasted.');
  fireEvent.click(getByRole('button', { name: 'Copy rewrite' }));
  expect(onCopyResult).toHaveBeenCalledWith('It is **noon**.');
});

function renderResult(overrides: Partial<HudState> = {}) {
  const onPasteResult = vi.fn();
  const noop = vi.fn();
  return {
    onPasteResult,
    ...render(<DictationHud hud={{ status: 'result', mode: 'dictate', levels: [], resultText: 'Dictated text', ...overrides }}
      onStop={noop} onCancel={noop} onPause={noop} onResume={noop} onUndo={noop} onRetry={noop}
      onSelectTarget={noop} onEditTargets={noop} onCopyResult={noop} onPasteResult={onPasteResult}
      onDismissResult={noop} />),
  };
}

it('offers Paste to cursor beside Copy on a dictation result', () => {
  const { getByRole, onPasteResult } = renderResult();
  const copy = getByRole('button', { name: 'Copy result' });
  const paste = getByRole('button', { name: 'Paste to cursor' });
  expect(copy.nextElementSibling).toBe(paste);
  fireEvent.click(paste);
  expect(onPasteResult).toHaveBeenCalledOnce();
});

it('replaces the paste icon with a spinner while keeping the result height stable', () => {
  const { getByRole, queryByRole, onPasteResult } = renderResult({ resultPaste: 'pending' });
  const button = getByRole('button', { name: 'Paste to cursor', busy: true });
  expect(button.hasAttribute('disabled')).toBe(true);
  expect(button.querySelector('.lucide-loader-circle')).not.toBeNull();
  expect(button.querySelector('.lucide-clipboard-paste')).toBeNull();
  expect(queryByRole('status')).toBeNull();
  fireEvent.click(button);
  expect(onPasteResult).not.toHaveBeenCalled();
});

it.each([
  ['not-sent', 'Couldn’t send the paste. Click a text field and try again.'],
  ['unverified', 'Paste sent. Check the text field before pasting again.'],
] as const)('shows the %s paste status', (resultPaste, message) => {
  const { getByRole } = renderResult({ resultPaste });
  expect(getByRole('status').textContent).toBe(message);
  expect(getByRole('button', { name: 'Paste to cursor' }).hasAttribute('disabled')).toBe(false);
});

it('keeps a copy-only Transform result copy-only', () => {
  const { getByRole, queryByRole } = renderResult({
    transformName: 'Polish',
    transformMessage: 'Copy the rewrite to use it elsewhere.',
  });
  expect(getByRole('button', { name: 'Copy result' })).toBeTruthy();
  expect(queryByRole('button', { name: 'Paste to cursor' })).toBeNull();
  expect(getByRole('status').textContent).toBe('Copy the rewrite to use it elsewhere.');
});
