// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopAssistantBridge } from '../../electron/desktopAssistantProtocol';
import { DesktopAssistantPanelView } from '../components/DesktopAssistantPanel';

afterEach(cleanup);
it('shows the listening status and stops from the orb', () => {
  const control = vi.fn();
  render(<DesktopAssistantPanelView state={{ phase: 'listening', id: 't' }} control={control} />);
  expect(screen.getByRole('status').textContent).toContain('Microphone on');
  expect(screen.getByRole('status').classList.contains('yy-assistant-sr-only')).toBe(true);
  expect(screen.queryByRole('button', { name: /open/i })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Stop assistant' }));
  expect(control).toHaveBeenCalledExactlyOnceWith('stop');
});

it('shows the last text response while visibly listening for a follow-up', () => {
  const control = vi.fn();
  render(<DesktopAssistantPanelView state={{ phase: 'listening', message: 'Asked Windows to open Zed.', id: 't' }} control={control} />);
  expect(control).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toContain('Listening');
  expect(screen.getByLabelText('Assistant response').textContent).toContain('Asked Windows to open Zed.');
  expect(screen.getAllByRole('button')).toHaveLength(1);
});

it('offers to open the relevant page alongside advice without starting the action on render', () => {
  const control = vi.fn();
  const state = {
    phase: 'listening' as const, id: 'turn', message: 'Put your headphones back into pairing mode.',
    offer: { title: 'Open Bluetooth settings', token: 'grant' },
  };
  render(<DesktopAssistantPanelView state={state} control={control} enableMarkup />);
  expect(screen.getByLabelText('Assistant response').textContent).toContain(state.message);
  expect(control).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: state.offer.title }));
  expect(control).toHaveBeenCalledWith('accept-offer', 'grant');
  fireEvent.click(screen.getByRole('button', { name: 'Mark screen' }));
  expect(control).toHaveBeenLastCalledWith('mark-screen');
});

it('shows actual search status with microphone off and immediate Stop', () => {
  const control = vi.fn();
  render(<DesktopAssistantPanelView state={{ phase: 'thinking', activity: 'searching', id: 't' }} control={control} />);
  expect(screen.getByRole('status').textContent).toContain('Searching the web');
  expect(screen.getByRole('status').textContent).toContain('Microphone off');
  fireEvent.click(screen.getByRole('button', { name: 'Stop assistant' }));
  expect(control).toHaveBeenCalledExactlyOnceWith('stop');
});


it('renders the opening action as plain text without writing animation', () => {
  const message = '<open> Discord</open>';
  render(<DesktopAssistantPanelView state={{ phase: 'thinking', activity: 'opening', id: 't', targetLabel: 'Discord', message }} control={vi.fn()} />);
  expect(screen.getByRole('main').getAttribute('data-phase')).toBe('opening');
  expect(screen.getByRole('status').textContent).toContain('Opening Discord…');
  const detail = screen.getByRole('main').querySelector('.yy-assistant-detail');
  expect(detail?.textContent).toBe(message);
  expect(detail?.querySelector('.yy-assistant-answer-caret')).toBeNull();
  expect(detail?.querySelector('open')).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
});

it('keeps the orb artwork decorative inside the labeled stop button', () => {
  render(<DesktopAssistantPanelView state={{ phase: 'listening', id: 't' }} control={vi.fn()} />);
  const orb = screen.getByRole('button', { name: 'Stop assistant' });
  const sphere = orb.querySelector('svg.yy-assistant-sphere');
  expect(sphere?.getAttribute('aria-hidden')).toBe('true');
  expect(sphere?.querySelector('circle')).toBeTruthy();
  expect(orb.querySelector('.yy-assistant-dismiss svg')?.closest('[aria-hidden]')?.getAttribute('aria-hidden')).toBe('true');
});

it('scales the orb from samples for the active listening turn only', () => {
  const dispose = vi.fn();
  const subscribe = vi.fn<DesktopAssistantBridge['onLevel']>(() => dispose);
  const control = vi.fn();
  const view = render(<DesktopAssistantPanelView state={{ phase: 'listening', id: 't' }} control={control} subscribeLevel={subscribe} />);
  const orb = screen.getByRole('button', { name: 'Stop assistant' });
  const sample = subscribe.mock.calls[0][0];
  sample({ id: 'old-turn', level: 1 });
  expect(orb.style.getPropertyValue('--yy-assistant-level')).toBe('');
  sample({ id: 't', level: 2 });
  expect(orb.style.getPropertyValue('--yy-assistant-level')).toBe('1');
  view.rerender(<DesktopAssistantPanelView state={{ phase: 'thinking', id: 't' }} control={control} subscribeLevel={subscribe} />);
  expect(dispose).toHaveBeenCalledOnce();
  expect(subscribe).toHaveBeenCalledOnce();
  expect(orb.style.getPropertyValue('--yy-assistant-level')).toBe('');
});

it('keeps replies scrollable and lets the user copy them from the response card', async () => {
  const message = 'Here is the answer. '.repeat(35);
  const copyResponse = vi.fn(async () => true);
  render(<DesktopAssistantPanelView state={{ phase: 'listening', message, id: 't' }} control={vi.fn()} copyResponse={copyResponse} />);
  const main = screen.getByRole('main');
  expect(main.getAttribute('data-result')).toBe('true');
  expect(screen.getByLabelText('Assistant response').getAttribute('tabindex')).toBe('0');
  expect(screen.getByRole('button', { name: 'Stop assistant' }).closest('.yy-assistant-card')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Copy response' }));
  await waitFor(() => expect(screen.getByText('Response copied.')).toBeTruthy());
  expect(copyResponse).toHaveBeenCalledOnce();
});

it('keeps the dismiss icon keyboard reachable without rendering a Close label', () => {
  render(<DesktopAssistantPanelView state={{ phase: 'error', message: 'Check your microphone.', id: 't' }} control={vi.fn()} />);
  const dismiss = screen.getByRole<HTMLButtonElement>('button', { name: 'Close assistant' });
  dismiss.focus();
  expect(document.activeElement).toBe(dismiss);
  expect(dismiss.textContent).toBe('');
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(screen.queryByText('Esc')).toBeNull();
});

it('keeps partial answer text visible without announcing it on every token', () => {
  render(<DesktopAssistantPanelView state={{ phase: 'thinking', activity: 'answering', message: 'First part', id: 't' }} control={vi.fn()} />);
  expect(screen.getByRole('status').textContent).toContain('Answering');
  expect(screen.getByText('First part').closest('p')?.getAttribute('aria-live')).toBe('off');
});

it('shows the exact command only as text and sends approval or rejection only from explicit clicks', () => {
  const control = vi.fn();
  const command = 'system.windows-version';
  render(<DesktopAssistantPanelView state={{
    phase: 'preview', id: 'session-1', token: 'action-1', title: 'Read Windows version', command,
  }} control={control} />);
  const group = screen.getByRole('group', { name: 'Command approval' });
  expect(group.querySelector('code')?.textContent).toBe(command);
  expect(group.textContent).not.toContain('action-1');
  expect(screen.getByRole('status').textContent).toContain('Microphone off.');
  expect(control).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Run command' }));
  fireEvent.click(screen.getByRole('button', { name: 'Stop assistant' }));
  expect(control.mock.calls).toEqual([['reject', 'action-1'], ['approve', 'action-1'], ['stop']]);
});

it('warns on the card when a command can change the PC, and only then', () => {
  const state = { phase: 'preview' as const, id: 's', token: 't', title: 'Run this PowerShell command', command: 'Remove-Item C:/temp/x', run: true as const };
  const view = render(<DesktopAssistantPanelView state={{ ...state, changes: true }} control={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Run' }).getAttribute('aria-describedby')).toContain('-changes');
  expect(screen.getByRole('group', { name: 'Command approval' }).textContent).toContain('This command may change your PC or send data off it.');
  view.rerender(<DesktopAssistantPanelView state={{ ...state, command: 'ipconfig' }} control={vi.fn()} />);
  expect(screen.getByRole('group', { name: 'Command approval' }).textContent).not.toContain('may change your PC');
});

it('renders command preview values with React text escaping and passes a replacement approval token', () => {
  const control = vi.fn();
  const command = '<not-html>fixed</not-html>';
  const state = { phase: 'preview' as const, id: 'session-1', token: 'first', title: 'Read Windows version', command };
  const view = render(<DesktopAssistantPanelView state={state} control={control} />);
  expect(screen.getByText(command).querySelector('not-html')).toBeNull();
  view.rerender(<DesktopAssistantPanelView state={{ ...state, token: 'second' }} control={control} />);
  fireEvent.click(screen.getByRole('button', { name: 'Run command' }));
  expect(control).toHaveBeenCalledExactlyOnceWith('approve', 'second');
});

it('paints full provider chunks immediately, animating only the added tail until the final answer', () => {
  const control = vi.fn();
  const stream = { phase: 'thinking' as const, activity: 'answering' as const, id: 't' };
  const view = render(<DesktopAssistantPanelView state={{ ...stream, message: 'First' }} control={control} />);
  const detail = screen.getByLabelText('Assistant response');
  expect(detail.textContent).toBe('First');
  expect(detail.querySelector('.yy-assistant-answer-tail')?.textContent).toBe('First');
  const caret = detail.querySelector('.yy-assistant-answer-caret');
  expect(caret?.getAttribute('aria-hidden')).toBe('true');

  view.rerender(<DesktopAssistantPanelView state={{ ...stream, message: 'First real chunk' }} control={control} />);
  expect(detail.textContent).toBe('First real chunk');
  expect(detail.querySelector('.yy-assistant-answer-tail')?.textContent).toBe(' real chunk');
  expect(detail.querySelector('.yy-assistant-answer-caret')).toBe(caret);
  expect(screen.getByRole('main').querySelector('div[aria-live=polite].yy-assistant-sr-only')?.textContent).toBe('');

  view.rerender(<DesktopAssistantPanelView state={{ phase: 'listening', id: 'next', message: 'First real chunk.' }} control={control} />);
  expect(detail.textContent).toBe('First real chunk.');
  expect(detail.querySelector('.yy-assistant-answer-tail, .yy-assistant-answer-caret')).toBeNull();
  expect(screen.getByRole('main').querySelector('div[aria-live=polite].yy-assistant-sr-only')?.textContent).toBe('First real chunk.');
});

it('replaces a corrected snapshot without duplicating any earlier text', () => {
  const control = vi.fn();
  const stream = { phase: 'thinking' as const, activity: 'answering' as const, id: 't' };
  const view = render(<DesktopAssistantPanelView state={{ ...stream, message: 'Old draft' }} control={control} />);
  view.rerender(<DesktopAssistantPanelView state={{ ...stream, message: 'Corrected draft' }} control={control} />);
  expect(screen.getByLabelText('Assistant response').textContent).toBe('Corrected draft');
});

it('follows new chunks only while at the bottom, including when the reply becomes final', () => {
  const control = vi.fn();
  const stream = { phase: 'thinking' as const, activity: 'answering' as const, id: 't' };
  const view = render(<DesktopAssistantPanelView state={{ ...stream, message: 'First' }} control={control} />);
  const detail = screen.getByLabelText('Assistant response');
  let height = 100;
  Object.defineProperties(detail, {
    clientHeight: { configurable: true, value: 50 },
    scrollHeight: { configurable: true, get: () => height },
  });
  detail.scrollTop = 50;
  fireEvent.scroll(detail);

  height = 130;
  view.rerender(<DesktopAssistantPanelView state={{ ...stream, message: 'First expansion' }} control={control} />);
  expect(detail.scrollTop).toBeGreaterThanOrEqual(80);

  detail.scrollTop = 12;
  fireEvent.scroll(detail);
  height = 160;
  view.rerender(<DesktopAssistantPanelView state={{ ...stream, message: 'First expansion while scrolled up' }} control={control} />);
  expect(detail.scrollTop).toBe(12);
  view.rerender(<DesktopAssistantPanelView state={{ phase: 'listening', id: 'next', message: 'First expansion while scrolled up.' }} control={control} />);
  expect(detail.scrollTop).toBe(12);
});

it('keeps status-only states free of answer text and writing animation', () => {
  render(<DesktopAssistantPanelView state={{ phase: 'thinking', activity: 'searching', id: 't' }} control={vi.fn()} />);
  expect(screen.queryByLabelText('Assistant response')).toBeNull();
  expect(screen.getByRole('main').querySelector('.yy-assistant-answer-caret')).toBeNull();
});

it('keeps a split accented character or emoji together in the newly animated tail', () => {
  const control = vi.fn();
  const stream = { phase: 'thinking' as const, activity: 'answering' as const, id: 't' };
  const view = render(<DesktopAssistantPanelView state={{ ...stream, message: 'Cafe' }} control={control} />);
  view.rerender(<DesktopAssistantPanelView state={{ ...stream, message: 'Cafe\u0301 👩' }} control={control} />);
  const detail = screen.getByLabelText('Assistant response');
  expect(detail.querySelector('.yy-assistant-answer-tail')?.textContent).toBe('e\u0301 👩');
  view.rerender(<DesktopAssistantPanelView state={{ ...stream, message: 'Cafe\u0301 👩‍🔬' }} control={control} />);
  expect(detail.querySelector('.yy-assistant-answer-tail')?.textContent).toBe('👩‍🔬');
  expect(detail.querySelector('p')?.getAttribute('dir')).toBe('auto');
});

it('captions only the activities the orb cannot show, without a second announcement', () => {
  const { container, rerender } = render(<DesktopAssistantPanelView control={vi.fn()}
    state={{ phase: 'thinking', id: 't', activity: 'opening', targetLabel: 'camera permissions' }} />);
  const caption = () => container.querySelector('.yy-assistant-caption');
  expect(caption()?.textContent).toBe('Opening camera permissions…');
  expect(caption()?.getAttribute('aria-hidden')).toBe('true');
  rerender(<DesktopAssistantPanelView control={vi.fn()} state={{ phase: 'thinking', id: 't', activity: 'searching' }} />);
  expect(caption()?.textContent).toBe('Searching the web…');
  rerender(<DesktopAssistantPanelView control={vi.fn()} state={{ phase: 'thinking', id: 't' }} />);
  expect(caption()).toBeNull();
  rerender(<DesktopAssistantPanelView control={vi.fn()} state={{ phase: 'listening', id: 't' }} />);
  expect(caption()).toBeNull();
});

it('marks the previous answer as stale while a new request runs and offers no copy of it', () => {
  const message = 'Your PC has 16 GB of memory.';
  const copyResponse = vi.fn(async () => true);
  const { rerender } = render(<DesktopAssistantPanelView control={vi.fn()} copyResponse={copyResponse}
    state={{ phase: 'listening', id: 't', message }} />);
  const card = () => screen.getByRole('region', { name: 'Response' });
  expect(card().hasAttribute('data-stale')).toBe(false);
  expect(screen.getByRole('button', { name: 'Copy response' })).toBeTruthy();
  rerender(<DesktopAssistantPanelView control={vi.fn()} copyResponse={copyResponse}
    state={{ phase: 'thinking', id: 't', activity: 'searching', message }} />);
  expect(card().hasAttribute('data-stale')).toBe(true);
  expect(screen.queryByRole('button', { name: 'Copy response' })).toBeNull();
  rerender(<DesktopAssistantPanelView control={vi.fn()} copyResponse={copyResponse}
    state={{ phase: 'thinking', id: 't', activity: 'answering', message: 'New answer' }} />);
  expect(card().hasAttribute('data-stale')).toBe(false);
});

it('shows a marked area with the model it will go to, and lets the user remove it', () => {
  const control = vi.fn();
  const { rerender } = render(<DesktopAssistantPanelView control={control}
    state={{ phase: 'listening', id: 't', attachment: { thumb: 'data:image/png;base64,dA==' } }} />);
  const chip = screen.getByRole('region', { name: 'Screen area for your next question' });
  expect(chip.textContent).toContain('Checking the image model…');
  rerender(<DesktopAssistantPanelView control={control}
    state={{ phase: 'listening', id: 't', attachment: { thumb: 'data:image/png;base64,dA==', destination: 'OpenAI · gpt-4.1' } }} />);
  expect(chip.textContent).toContain('Sent to OpenAI · gpt-4.1 when you speak');
  fireEvent.click(screen.getByRole('button', { name: 'Remove screen area' }));
  expect(control).toHaveBeenCalledExactlyOnceWith('drop-attachment');
});

it('shows Markdown lists in an answer as real lists, keeping the text around them', () => {
  const message = 'Firefox has other channels:\n\n- ESR – longer security updates.\n- Beta – the next version.\n\nTo switch:\n1. Download it.\n2. Install it.';
  render(<DesktopAssistantPanelView state={{ phase: 'listening', message, id: 't' }} control={vi.fn()} />);
  const response = screen.getByLabelText('Assistant response');
  expect([...response.querySelectorAll('p')].map(p => p.textContent)).toEqual(['Firefox has other channels:', 'To switch:']);
  expect([...response.querySelectorAll('ul > li')].map(li => li.textContent)).toEqual(['ESR – longer security updates.', 'Beta – the next version.']);
  expect([...response.querySelectorAll('ol > li')].map(li => li.textContent)).toEqual(['Download it.', 'Install it.']);
});

it('renders bold, code and code blocks in a finished answer instead of showing Markdown symbols', () => {
  const message = 'Run **ipconfig** or `Get-NetIPAddress`:\n\n```\nGet-NetIPAddress -AddressFamily IPv4\n```';
  render(<DesktopAssistantPanelView state={{ phase: 'listening', message, id: 't' }} control={vi.fn()} />);
  const response = screen.getByLabelText('Assistant response');
  expect(response.textContent).not.toMatch(/\*\*|`/);
  expect(response.querySelector('strong')?.textContent).toBe('ipconfig');
  expect(response.querySelector('pre code')?.textContent).toBe('Get-NetIPAddress -AddressFamily IPv4\n');
});

describe('tasks', () => {
  const to = { text: 'Groq · model-a', image: 'Gemini · model-b' };
  it('shows the task under the orb, with a Stop button and no card', () => {
    const control = vi.fn();
    render(<DesktopAssistantPanelView control={control}
      state={{ phase: 'thinking', activity: 'acting', id: 't', targetLabel: 'Clicking **Mute** in Discord', goal: 'Muting you', destinations: to }} />);
    expect(screen.getByRole('main').getAttribute('data-phase')).toBe('acting');
    expect(screen.getByLabelText('Task').textContent).toBe('Muting you');
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Clicking **Mute** in Discord');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(control).toHaveBeenCalledExactlyOnceWith('stop-task');
  });

  it('shows what the user has to do instead of the task', () => {
    render(<DesktopAssistantPanelView control={vi.fn()} state={{ phase: 'thinking', activity: 'acting', id: 't', targetLabel: 'Please leave the mouse still so I can work', wanted: true, goal: 'Muting you', destinations: to }} />);
    expect(screen.getByLabelText('Task').textContent).toBe('Please leave the mouse still so I can work');
  });

  it('says that the AI is slow, and leaves out an answer that is written on the screen', () => {
    render(<DesktopAssistantPanelView control={vi.fn()} state={{ phase: 'thinking', id: 't', activity: 'acting', goal: 'Muting you', slow: true }} />);
    expect(screen.getByText('No answer yet, trying again')).toBeTruthy();
    cleanup();
    render(<DesktopAssistantPanelView control={vi.fn()} state={{ phase: 'thinking', id: 't', activity: 'answering', message: 'It is sunny.', onScreen: true }} />);
    expect(document.querySelector('.yy-assistant-card')).toBeNull();
  });

  it('leaves a question that is on the screen out of the panel, but still announces it', () => {
    render(<DesktopAssistantPanelView control={vi.fn()} state={{ phase: 'listening', id: 't', message: 'Which channel?', plain: true, task: true, onScreen: true, goal: 'Muting you' }} />);
    expect(screen.queryByLabelText('Assistant response')).toBeNull();
    expect(screen.getByLabelText('Task').textContent).toBe('Muting you');
    expect(screen.getAllByText('Which channel?')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('says that the microphone is on while it works', () => {
    render(<DesktopAssistantPanelView control={vi.fn()} state={{ phase: 'thinking', activity: 'acting', id: 't', targetLabel: 'Clicking Mute', destinations: to, hearing: true }} />);
    expect(screen.getByLabelText('Still listening')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Microphone on.');
  });

  it('shows a question from a task as plain text, with Stop and without Mark screen', () => {
    const control = vi.fn();
    const message = 'Open **[this](https://example.com)**?';
    render(<DesktopAssistantPanelView control={control} enableMarkup state={{ phase: 'listening', id: 't', message, plain: true, task: true }} />);
    const detail = screen.getByLabelText('Assistant response');
    expect(detail.textContent).toBe(message);
    expect(detail.querySelector('a, strong')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark screen' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(control).toHaveBeenCalledExactlyOnceWith('stop-task');
  });
});

describe('typing and mute', () => {
  const show = (state: Parameters<typeof DesktopAssistantPanelView>[0]['state']) => {
    const control = vi.fn();
    render(<DesktopAssistantPanelView state={state} control={control} enableInput enableMarkup />);
    return control;
  };

  it('offers both beside the orb, also while a task works', () => {
    const control = show({ phase: 'thinking', activity: 'acting', id: 't', targetLabel: 'Clicking Mute', goal: 'Mute' });
    fireEvent.click(screen.getByRole('button', { name: 'Mute microphone' }));
    expect(control).toHaveBeenLastCalledWith('mute');
    fireEvent.click(screen.getByRole('button', { name: 'Type instead' }));
    expect(control).toHaveBeenLastCalledWith('type-open');
  });

  it('sends what was typed with Enter, and closes only the field with Escape', () => {
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    const control = show({ phase: 'starting', id: 't', typing: true });
    const field = screen.getByRole('textbox', { name: 'Type a request' });
    expect(document.activeElement).toBe(field);
    fireEvent.submit(field);
    expect(control).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: ' افتح المتصفح ' } });
    fireEvent.submit(field);
    expect(control).toHaveBeenLastCalledWith('type', 'افتح المتصفح');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(control).toHaveBeenLastCalledWith('type-close');
    expect(outside).not.toHaveBeenCalled();
    window.removeEventListener('keydown', outside);
  });

  it('says that the microphone is off when muted, and that an answer is wanted', () => {
    show({ phase: 'starting', id: 't', muted: true, typing: true, task: true, goal: 'Waiting for your answer', message: 'Which one?' });
    expect(screen.getByRole('button', { name: 'Mute microphone' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Type your answer' })).toBeTruthy();
    expect(screen.getByText('Waiting for you to type Microphone off.')).toBeTruthy();
  });
});
