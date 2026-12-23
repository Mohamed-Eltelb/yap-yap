import { describe, expect, it } from 'vitest';
import {
  AGENT_KEYS,
  agentActionRisk,
  agentActionVerdict,
  describeAgentAction,
  isSecretAgentField,
  modelObservation,
  parseAgentAction,
  redactAgentValue,
  type AgentAction,
  type AgentElement,
  type AgentObservation,
} from '../../electron/desktopAssistantAgentActions';

const box = { left: 0, top: 0, right: 10, bottom: 10 };
const el = (o: Partial<AgentElement> & { id: string }): AgentElement => ({ stamp: 's', kind: 'Edit', name: '', bounds: box, ...o });
const win = (process: string, title = process, dialog?: true) => ({ hwnd: '1', title, process, ...(dialog ? { dialog } : {}) });
const obs = (elements: AgentElement[], window = win('notepad'), extra: Partial<AgentObservation> = {}): AgentObservation => ({
  window,
  elements,
  windows: [{ id: 'w1', hwnd: '2', app: 'Chrome' }],
  ...extra,
});
const shot = { pngDataUrl: 'data:image/png;base64,AAAA', width: 1000, height: 600, window: { left: 0, top: 0, right: 1000, bottom: 600 } };

const notepadDoc = el({ id: 'e1', kind: 'Document', name: 'Text editor', editable: true, multiline: true, focused: true });
const risk = (action: AgentAction, o: AgentObservation) => agentActionRisk(action, o);
/** What a model that sees nothing wrong says about a press, so that a card can only come from the rule under test. */
const PLAIN = { risky: false, english: 'Open', effect: 'Open the page' };

describe('parseAgentAction', () => {
  const o = obs([el({ id: 'e3', kind: 'Button', name: 'Next' }), notepadDoc], win('notepad'), { screenshot: shot });

  it('parses one JSON action, also inside a code fence', () => {
    expect(parseAgentAction('```json\n{"action":"click","element":"e3"}\n```', o)).toEqual({ action: { action: 'click', element: 'e3' } });
    expect(parseAgentAction('Sure: {"action":"click","element":"e3","risky":true,"goal":" Read the\\nnext page "}', o)).toEqual({
      action: { action: 'click', element: 'e3', risky: true, goal: 'Read the next page' },
    });
  });

  it('reads what goes on the screen, and leaves out what makes no sense', () => {
    expect(parseAgentAction(JSON.stringify({ action: 'ask_user', question: 'Which?', title: ' Two\nalike ', about: ['e3', 'e3', 'nope', 4, 'e1'],
      notes: [{ text: 'Next to it', element: 'e1' }, { text: 'Nowhere', element: 'gone' }, { text: ' ' }, { text: 'Too many' }] }), o)).toEqual({
      action: { action: 'ask_user', question: 'Which?', title: 'Two alike', about: ['e3', 'e1'], notes: [{ text: 'Next to it', element: 'e1' }, { text: 'Nowhere' }] },
    });
    expect(parseAgentAction('{"action":"ask_user","question":"Which?","about":"e3","notes":{},"title":7,"goal":[]}', o)).toEqual({ action: { action: 'ask_user', question: 'Which?' } });
    expect(parseAgentAction('{"action":"done","message":"Here.","notes":[{"text":"This one","element":"e3"}]}', o)).toEqual({
      action: { action: 'done', message: 'Here.', notes: [{ text: 'This one', element: 'e3' }] },
    });
  });

  it('rejects unknown actions, ids and keys', () => {
    const errorOf = (reply: string, ob = o) => {
      const r = parseAgentAction(reply, ob);
      expect('error' in r).toBe(true);
      return 'error' in r ? r.error : '';
    };
    expect(errorOf('{"action":"drag"}')).toMatch(/drag/);
    expect(errorOf('{"action":"click","element":"e99"}')).toMatch(/e99/);
    expect(errorOf('{"action":"switch_to","window":"w99"}')).toMatch(/w99/);
    expect(errorOf('{"action":"keys","combo":"win+r"}')).toMatch(/win/);
    expect(errorOf('not json')).toMatch(/JSON/);
    expect(errorOf('{"action":"click_at","x":5,"y":5}', obs([]))).toMatch(/screenshot/);
    expect(errorOf('{"action":"click_at","x":1000,"y":5}')).toMatch(/outside/);
    expect(errorOf('{"action":"click_at","x":5,"y":-1}')).toMatch(/outside/);
    expect(parseAgentAction('{"action":"click_at","x":5,"y":599}', o)).toEqual({ action: { action: 'click_at', x: 5, y: 599 } });
    expect(parseAgentAction('{"action":"wait","seconds":60}', o)).toEqual({ action: { action: 'wait', seconds: 5 } });
    expect(parseAgentAction('{"action":"switch_to","window":"w1"}', o)).toEqual({ action: { action: 'switch_to', window: 'w1' } });
  });

  it('asks what becomes of the text in a field, and replaces only what the model has seen', () => {
    const at = (more: object) => ({ window: { hwnd: '1', title: 'T', process: 'Discord' }, windows: [], elements: [{ id: 'e1', stamp: 's', kind: 'Edit', name: 'Group name', bounds: { left: 0, top: 0, right: 9, bottom: 9 }, editable: true, focused: true, ...more }] }) as AgentObservation;
    const type = (more: object, replace?: unknown) => parseAgentAction(JSON.stringify({ action: 'type', element: 'e1', text: 'Unemployed', ...(replace !== undefined ? { replace } : {}) }), at(more));
    expect(type({ value: 'Unemployed people' })).toMatchObject({ error: expect.stringContaining('"replace"') });
    expect(type({ value: 'Unemployed people' }, 'yes')).toHaveProperty('error');
    expect(type({ value: 'Unemployed people' }, true)).toMatchObject({ action: { action: 'type', replace: true } });
    expect(type({ value: 'Unemployed people' }, false)).toMatchObject({ action: { action: 'type' } });
    for (const empty of [{}, { value: '' }, { value: '\ufeff\n' }]) expect(type(empty)).toHaveProperty('action');
    // It sees all of a long text in the field it is in, and only the beginning elsewhere.
    const long = 'word '.repeat(300);
    expect(type({ value: long }, true)).toHaveProperty('action');
    expect(modelObservation(at({ value: long })).elements[0]).toMatchObject({ value: long });
    expect(type({ value: long, focused: undefined }, true)).toMatchObject({ error: expect.stringContaining('Click into the field first') });
    expect(modelObservation(at({ value: long, focused: undefined })).elements[0]).toHaveProperty('more');
    for (const part of [{ value: 'x'.repeat(4001) }, { value: 'x', valueCut: true }, { value: 'card 4111 1111 1111 1111' }]) {
      expect(type(part, true)).toMatchObject({ error: expect.stringContaining('would lose text') });
      expect(type(part, false)).toHaveProperty('action');
    }
  });

  it('never throws and checks the type of every field', () => {
    for (const reply of ['[]', 'null', '7', '"x"', '{}', '{"action":5}', '{"action":"click"}', '{"action":"click","element":3}',
      '{"action":"click","element":"e3","risky":"no"}',
      '{"action":"click_at","x":"5","y":5}', '{"action":"click_at","x":null,"y":5}', '{"action":"wait","seconds":"2"}',
      '{"action":"wait","seconds":null}', '{"action":"keys","combo":5}', '{"action":"type","text":5}',
      '{"action":"scroll","direction":"left"}', '{"action":"done"}', '{"action":"ask_user","question":""}', '{', '}{',
      '{"action":"__proto__"}', '{"__proto__":{"action":"click"}}']) {
      const r = parseAgentAction(reply, o);
      expect(r, reply).toHaveProperty('error');
    }
    expect(parseAgentAction(undefined as unknown as string, o)).toHaveProperty('error');
    expect(parseAgentAction('{"action":"click","element":"e1"}', undefined as unknown as AgentObservation)).toHaveProperty('error');
  });

  it.each(['english', 'effect'] as const)('keeps "%s" of a press, and drops one that cannot be judged', field => {
    const english = (value: unknown) => {
      const r = parseAgentAction(JSON.stringify({ action: 'click', element: 'e3', risky: false, [field]: value }), o);
      if ('error' in r) throw new Error(r.error);
      return r.action[field];
    };
    expect(english(' Send ')).toBe('Send');
    // Not an error: the click still gets its card, and the user decides.
    for (const value of [undefined, null, 5, true, {}, ['Next'], '', '   ']) expect(english(value), JSON.stringify(value)).toBeUndefined();
    // Cutting a long one could cut off the word that matters.
    expect(english(`${'Next '.repeat(60)}Send`)).toBeUndefined();
  });

  it('says what is wrong when a reply holds several actions, and takes none of them', () => {
    const several = ['{"action":"click","element":"e3"}\n{"action":"done","message":"ok"}', '{"action":"done","message":"a } b"} {"action":"done","message":"ok"}',
      '[{"action":"click","element":"e3"},{"action":"done","message":"ok"}]', '```json\n{"action":"click","element":"e3"}\n```\n```json\n{"action":"wait","seconds":1}\n```',
      // A second one that was cut off: the first was written with more to come, so it does not run either.
      '{"action":"click","element":"e3"}\n{"action":"type","element":"e1","text":"hel', '{"action":"click","element":"e3"} {', '[{"action":"click","element":"e3"},{"action":"do'];
    for (const reply of several) expect(parseAgentAction(reply, o), reply).toEqual({ error: expect.stringMatching(/more than one action/) });
    // Broken for another reason: a text that was cut off, or a real line break inside it.
    for (const reply of ['{"action":"type","text":"a}', '{"action":"type","element":"e1","text":"a\nb"}']) {
      expect(parseAgentAction(reply, o), reply).toEqual({ error: 'The reply is not valid JSON' });
    }
  });

  it('ignores unknown fields', () => {
    expect(parseAgentAction('{"action":"done","message":"All set","extra":{"a":1},"risky":null}', o)).toEqual({
      action: { action: 'done', message: 'All set' },
    });
  });

  it('normalises key combos before anything else sees them', () => {
    const combos: Record<string, string> = {
      'Control+Shift+TAB': 'ctrl+shift+tab',
      'shift + ctrl + tab': 'ctrl+shift+tab',
      'Shift+Ctrl+Alt+A': 'ctrl+alt+shift+a',
      Escape: 'esc',
      Return: 'enter',
      'CTRL+Enter': 'ctrl+enter',
      'PgDn': 'pagedown',
      F5: 'f5',
    };
    for (const [raw, want] of Object.entries(combos)) {
      expect(parseAgentAction(JSON.stringify({ action: 'keys', combo: raw }), o), raw).toEqual({ action: { action: 'keys', combo: want } });
    }
    for (const bad of ['', 'ctrl', 'ctrl+', 'ctrl++a', 'a+b', 'ctrl+ctrl+a', 'meta+a', 'cmd+c', 'ctrl+f13', 'alt+gr', 'ctrl+shift']) {
      expect(parseAgentAction(JSON.stringify({ action: 'keys', combo: bad }), o), bad).toHaveProperty('error');
    }
  });

  it('refuses line breaks and tabs in a field that is not multi-line', () => {
    const o2 = obs([el({ id: 'e1', editable: true, name: 'Search', focused: true }), el({ id: 'e2', editable: true, multiline: true, name: 'Body' })]);
    expect(parseAgentAction(JSON.stringify({ action: 'type', element: 'e1', text: 'hi\n' }), o2)).toHaveProperty('error');
    expect(parseAgentAction(JSON.stringify({ action: 'type', element: 'e1', text: 'a\tb' }), o2)).toHaveProperty('error');
    expect(parseAgentAction(JSON.stringify({ action: 'type', text: 'hi\r' }), o2)).toHaveProperty('error');
    for (const sep of ['\u2028', '\u2029', '\u0085', '\u000b', '\u000c']) {
      expect(parseAgentAction(JSON.stringify({ action: 'type', element: 'e1', text: `a${sep}b` }), o2), JSON.stringify(sep)).toHaveProperty('error');
    }
    expect(parseAgentAction(JSON.stringify({ action: 'type', element: 'e2', text: 'a\nb' }), o2)).toEqual({ action: { action: 'type', element: 'e2', text: 'a\nb' } });
    expect(parseAgentAction(JSON.stringify({ action: 'type', element: 'e2', text: 'a\tb' }), o2)).toEqual({ action: { action: 'type', element: 'e2', text: 'a\tb' } });
    // No target at all: it cannot be shown to be multi-line.
    expect(parseAgentAction(JSON.stringify({ action: 'type', text: 'a\nb' }), obs([]))).toHaveProperty('error');
  });

  it('rejects empty, oversized and control-character text, and keeps Arabic and emoji', () => {
    const t = (text: string) => parseAgentAction(JSON.stringify({ action: 'type', element: 'e1', text }), o);
    expect(t('')).toHaveProperty('error');
    expect(t('a'.repeat(4001))).toHaveProperty('error');
    expect(t('a'.repeat(4000))).not.toHaveProperty('error');
    expect(t('a\u0000b')).toHaveProperty('error');
    expect(t('a\u001bb')).toHaveProperty('error');
    expect(t('a\u007fb')).toHaveProperty('error');
    expect(t('a\u0090b')).toHaveProperty('error');
    expect(t('مرحبا 👋🏽 👨‍👩‍👧')).toEqual({ action: { action: 'type', element: 'e1', text: 'مرحبا 👋🏽 👨‍👩‍👧' } });
    const err = t('');
    expect('error' in err && err.error).toMatch(/empty/);
    const long = t('a'.repeat(4001));
    expect('error' in long && long.error).toMatch(/4000|4,000/);
  });

  it('accepts a scroll with or without an element and refuses a missing one', () => {
    expect(parseAgentAction('{"action":"scroll","direction":"down"}', o)).toEqual({ action: { action: 'scroll', direction: 'down' } });
    expect(parseAgentAction('{"action":"zoom","direction":"in","times":50}', o)).toEqual({ action: { action: 'zoom', direction: 'in' } });
    expect(parseAgentAction('{"action":"zoom","direction":"up"}', o)).toHaveProperty('error');
    expect(parseAgentAction('{"action":"scroll","direction":"up","element":"e3"}', o)).toEqual({ action: { action: 'scroll', direction: 'up', element: 'e3' } });
    expect(parseAgentAction('{"action":"scroll","direction":"up","element":"nope"}', o)).toHaveProperty('error');
  });

  it('refuses ids that appear twice', () => {
    const dup = obs([el({ id: 'e1', name: 'A' }), el({ id: 'e1', name: 'B' })]);
    expect(parseAgentAction('{"action":"click","element":"e1"}', dup)).toHaveProperty('error');
  });
});

describe('agentActionRisk', () => {
  const type = (text: string, element?: string, extra: Partial<AgentAction> = {}) => ({ action: 'type', text, ...(element ? { element } : {}), ...extra }) as AgentAction;
  const keys = (combo: string, extra: Partial<AgentAction> = {}) => ({ action: 'keys', combo, ...PLAIN, ...extra }) as AgentAction;
  const click = (element: string, extra: Partial<AgentAction> = {}) => ({ action: 'click', element, ...PLAIN, ...extra }) as AgentAction;

  it('treats line breaks as safe only in verified editors', () => {
    const notepad = obs([notepadDoc]);
    expect(risk(type('a\nb', 'e1', { risky: false }), notepad)).toBe('safe');
    expect(risk(type('a\tb', 'e1', { risky: false }), notepad)).toBe('safe');
    expect(risk(type('a\u2028b', 'e1'), notepad)).toBe('safe');
    expect(risk(keys('shift+enter', { risky: false }), notepad)).toBe('safe');
    expect(risk(keys('enter', { risky: false }), notepad)).toBe('safe');
    expect(risk(keys('SHIFT + Enter'), notepad)).toBe('safe');

    const discord = obs([{ ...notepadDoc, name: 'Message #general' }], win('Discord'));
    const browser = obs([{ ...notepadDoc, kind: 'Edit', name: 'Comment' }], win('chrome'));
    const dialog = obs([notepadDoc], win('notepad', 'Save As', true));
    for (const o of [discord, browser, dialog]) {
      expect(risk(type('a\nb', 'e1', { risky: false }), o)).toBe('risky');
      expect(risk(type('a\tb', 'e1', { risky: false }), o)).toBe('risky');
      expect(risk(type('a\u0085b', 'e1', { risky: false }), o)).toBe('risky');
      expect(risk(keys('shift+enter', { risky: false }), o)).toBe('risky');
      expect(risk(keys('enter', { risky: false }), o)).toBe('risky');
    }
    // Plain text is fine in all of them.
    expect(risk(type('hello', 'e1'), discord)).toBe('safe');
    // A single-line field in Notepad does not make a line break safe.
    const single = obs([{ ...notepadDoc, multiline: undefined }]);
    expect(risk(type('a\nb', 'e1'), single)).toBe('risky');
  });

  it('always asks before pasting', () => {
    const search = obs([el({ id: 'e1', name: 'Search', editable: true, focused: true })], win('chrome'));
    expect(risk(keys('ctrl+v', { risky: false }), obs([notepadDoc]))).toBe('risky');
    expect(risk(keys('ctrl+v', { risky: false }), search)).toBe('risky');
    expect(risk(keys('V+Control', { risky: false }), search)).toBe('risky');
    expect(risk(keys('ctrl+shift+v'), search)).toBe('risky');
    const paste = obs([el({ id: 'e2', kind: 'Button', name: 'Paste' })]);
    expect(risk(click('e2', { risky: false }), paste)).toBe('risky');
  });

  it('marks risky clicks whatever the model says', () => {
    const names = ['Send', 'Leave call', 'Hang up', 'Disconnect', 'Discard', 'Close without saving', 'Call Ahmed', "Don't save", 'Sign out'];
    for (const name of names) {
      expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind: 'Button', name })], win('Discord'))), name).toBe('risky');
    }
    expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind: 'Button', name: '' })]))).toBe('risky');
    expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind: 'Button', name: '   ' })]))).toBe('risky');
    for (const name of ['Close tab', 'Next', 'Play', 'Calendar', 'Pinned messages']) {
      expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind: 'Button', name })], win('chrome'))), name).toBe('safe');
    }
    expect(risk(click('e1', { risky: true }), obs([el({ id: 'e1', kind: 'Button', name: 'Next' })]))).toBe('risky');
    // An id that is not on screen cannot be judged.
    expect(risk(click('e9'), obs([el({ id: 'e1', kind: 'Button', name: 'Next' })]))).toBe('risky');
  });

  it('keeps the dialog-title protection', () => {
    const ok = el({ id: 'e1', kind: 'Button', name: 'OK' });
    expect(risk(click('e1', { risky: false }), obs([ok], win('explorer', 'Delete this file?', true)))).toBe('risky');
    expect(risk(click('e1', { risky: false }), obs([{ ...ok, context: 'Delete message' }], win('Discord')))).toBe('risky');
    const next = el({ id: 'e1', kind: 'Button', name: 'Next' });
    expect(risk(click('e1', { risky: false }), obs([next], win('chrome', 'How to delete a file - Chrome')))).toBe('safe');
  });

  it('judges whole key combinations against the focus', () => {
    const btn = (name: string) => obs([el({ id: 'e1', kind: 'Button', name, focused: true })], win('Discord'));
    expect(risk(keys('space', { risky: false }), btn('Send'))).toBe('risky');
    expect(risk(keys('enter', { risky: false }), btn('Send'))).toBe('risky');
    expect(risk(keys('space', { risky: false }), btn('Play'))).toBe('safe');
    expect(risk(keys('enter'), btn('Play'))).toBe('safe');
    expect(risk(keys('Space'), obs([]))).toBe('risky');

    const secret = obs([el({ id: 'e1', name: 'Password', secret: true, editable: true, focused: true })], win('chrome'));
    expect(risk(keys('ctrl+v'), secret)).toBe('blocked');
    expect(risk(keys('a'), secret)).toBe('blocked');
    expect(risk(keys('shift+enter'), secret)).toBe('blocked');
    expect(risk(keys('tab'), secret)).toBe('safe');
    expect(risk(keys('Shift+Tab'), secret)).toBe('safe');
    expect(risk(keys('Escape'), secret)).toBe('safe');
    expect(risk(keys('ctrl+shift+tab'), secret)).toBe('blocked');

    const list = obs([el({ id: 'e1', kind: 'ListItem', name: 'report.docx', focused: true })], win('explorer'));
    expect(risk(keys('alt+f4'), list)).toBe('risky');
    expect(risk(keys('ctrl+s'), list)).toBe('risky');
    expect(risk(keys('delete'), list)).toBe('risky');
    expect(risk(keys('ctrl+w'), obs([], win('notepad')))).toBe('risky');
    expect(risk(keys('ctrl+w'), obs([], win('chrome')))).toBe('safe');
    expect(risk(keys('Ctrl+W'), obs([], win('Chrome.exe')))).toBe('safe');
    expect(risk(keys('ctrl+w'), obs([], win('chrome', 'Open', true)))).toBe('risky');
    for (const c of ['ctrl+t', 'ctrl+l', 'alt+left', 'alt+right']) expect(risk(keys(c), obs([], win('msedge'))), c).toBe('safe');
    for (const c of ['tab', 'shift+tab', 'esc', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'ctrl+a', 'ctrl+f', 'ctrl+tab', 'ctrl+shift+tab']) {
      expect(risk(keys(c), list), c).toBe('safe');
    }
    // Order, case and aliases cannot move a combination to a safer row.
    expect(risk(keys('Shift+Ctrl+Tab'), list)).toBe('safe');
    expect(risk(keys('Control+S'), list)).toBe('risky');
    expect(risk(keys('S+Control'), list)).toBe('risky');
    expect(risk(keys('win+r'), list)).toBe('risky');
    expect(risk(keys('ctrl+c'), list)).toBe('safe');
    expect(risk(keys('ctrl+z'), list)).toBe('safe');
    expect(risk(keys('shift+up'), list)).toBe('risky');
    expect(risk(keys('not a key'), list)).toBe('risky');

    const field = obs([el({ id: 'e1', name: 'Body', editable: true, focused: true })], win('Discord'));
    for (const c of ['space', 'backspace', 'delete', 'a', 'Z', '7', 'shift+a', 'shift+7']) expect(risk(keys(c), field), c).toBe('safe');
    expect(risk(keys('ctrl+b'), field)).toBe('risky');
    expect(risk(keys('shift+space'), field)).toBe('risky');
    // Two things look focused: nothing is certain.
    const two = obs([el({ id: 'e1', editable: true, focused: true }), el({ id: 'e2', editable: true, focused: true })]);
    expect(risk(keys('a'), two)).toBe('risky');
    expect(risk(keys('ctrl+c'), two)).toBe('risky');
  });

  it('asks before Enter and Space where the focus is on a whole page, window, pane or group', () => {
    for (const process of ['chrome', 'notepad', 'Discord']) {
      for (const kind of ['Document', 'Window', 'Pane', 'Group']) {
        const area = obs([el({ id: 'e1', kind, name: 'News', focused: true })], win(process));
        for (const combo of ['enter', 'space']) expect(risk(keys(combo, { risky: false }), area), `${combo} on ${kind} in ${process}`).toBe('risky');
        for (const combo of ['tab', 'esc', 'down', 'pagedown']) expect(risk(keys(combo), area), `${combo} on ${kind} in ${process}`).toBe('safe');
      }
    }
    expect(risk(keys('space'), obs([el({ id: 'e1', kind: 'Group', name: 'Body', editable: true, focused: true })], win('Discord')))).toBe('safe');
  });

  it('needs no word of the AI that Enter in a search box is harmless', () => {
    const enter = (name: string, more: object = {}) => risk({ action: 'keys', combo: 'enter', english: 'Enter', ...more } as AgentAction, obs([el({ id: 'e1', kind: 'Edit', name, editable: true, focused: true })], win('XboxPcAppCE')));
    expect(enter('Search for games, people, and more')).toBe('safe');
    expect(enter('Search for games, people, and more', { risky: true })).toBe('risky');
    expect(enter('Message')).toBe('risky');
  });

  it('asks before Enter except in search and browser address boxes', () => {
    const field = (name: string, process: string, extra: Partial<AgentElement> = {}, w = win(process)) =>
      obs([el({ id: 'e1', name, editable: true, focused: true, ...extra })], w);
    const enter = keys('enter', { risky: false });
    expect(risk(enter, field('Message #general', 'Discord'))).toBe('risky');
    expect(risk(enter, field('', 'Discord'))).toBe('risky');
    expect(risk(keys('ctrl+enter', { risky: false }), field('Search', 'Discord'))).toBe('risky');
    expect(risk(enter, field('Search', 'Discord'))).toBe('safe');
    expect(risk(enter, field('Find in page', 'chrome'))).toBe('safe');
    const typed = { ownUi: true, value: 'weather' } as const;
    expect(risk(enter, field('Address and search bar', 'chrome', typed))).toBe('safe');
    expect(risk(enter, field('Search or enter web address', 'msedge', typed))).toBe('safe');
    expect(risk(enter, field('Search', 'explorer'))).toBe('safe');
    expect(risk(enter, field('Search', 'raycast'))).toBe('refused');
    expect(risk(enter, field('Address', 'Discord'))).toBe('risky');
    expect(risk(enter, field('Search', 'Discord', { multiline: true }))).toBe('risky');
    expect(risk(enter, field('Search', 'Discord', {}, win('Discord', 'Find', true)))).toBe('risky');
    expect(risk(enter, field('Search', 'Discord', { context: 'Delete message' }))).toBe('risky');
    expect(risk(enter, obs([], win('Discord')))).toBe('risky');
  });

  it('asks before clicking by coordinates or typing into an unknown place', () => {
    expect(risk({ action: 'click_at', x: 5, y: 5, ...PLAIN }, obs([], win('Discord'), { screenshot: shot }))).toBe('risky');
    expect(risk(type('hello'), obs([el({ id: 'e1', name: 'Body', editable: true })]))).toBe('risky');
    expect(risk(type('hello', 'e9'), obs([el({ id: 'e1', name: 'Body', editable: true })]))).toBe('risky');
    expect(risk(type('hello', 'e1'), obs([el({ id: 'e1', kind: 'Text', name: 'Label' })]))).toBe('risky');
    expect(risk(type('hello', 'e1'), obs([el({ id: 'e1', name: 'Body', editable: true })], win('Discord')))).toBe('safe');
    expect(risk(type('hello'), obs([el({ id: 'e1', name: 'Body', editable: true, focused: true })], win('Discord')))).toBe('safe');
    expect(risk(type('hello', 'e1', { risky: true }), obs([el({ id: 'e1', name: 'Body', editable: true })], win('Discord')))).toBe('risky');
    expect(risk(type('a\u0007b', 'e1'), obs([el({ id: 'e1', name: 'Body', editable: true })], win('Discord')))).toBe('risky');
  });

  it('blocks secrets and terminals', () => {
    const secret = obs([el({ id: 'e1', name: 'Anything', secret: true, editable: true })], win('chrome'));
    expect(risk(type('x', 'e1'), secret)).toBe('blocked');
    expect(risk(type('x'), obs([el({ id: 'e1', name: 'Anything', secret: true, editable: true, focused: true })], win('chrome')))).toBe('blocked');
    // The name alone is enough, even when the flag was missed.
    expect(risk(type('x', 'e1'), obs([el({ id: 'e1', name: 'Card number', editable: true })], win('chrome')))).toBe('blocked');
    expect(risk(type('x', 'e1', { risky: false }), obs([el({ id: 'e1', name: 'Body', automationId: 'txtPassword', editable: true })], win('chrome')))).toBe('blocked');

    const shellFocus = el({ id: 'e1', name: 'Terminal', editable: true, focused: true });
    for (const p of ['WindowsTerminal', 'WindowsTerminal.exe', 'mstsc', 'cmd', 'powershell_ise', 'putty', 'plink', 'wsl', 'bash', 'AnyDesk', 'vmware']) {
      expect(risk(type('ls', 'e1'), obs([shellFocus], win(p))), p).toBe('blocked');
      expect(risk(keys('enter'), obs([shellFocus], win(p))), p).toBe('blocked');
      expect(risk(keys('ctrl+c'), obs([shellFocus], win(p))), p).toBe('blocked');
      expect(risk(keys('tab'), obs([], win(p))), p).toBe('blocked');
    }
    for (const p of ['Code', 'idea64']) {
      const term = el({ id: 'e1', name: 'Terminal', editable: true, focused: true, terminal: true });
      expect(risk(type('ls', 'e1'), obs([term], win(p)))).toBe('blocked');
      expect(risk(type('ls'), obs([term], win(p)))).toBe('blocked');
      expect(risk(keys('enter'), obs([term], win(p)))).toBe('blocked');
      expect(risk(keys('ctrl+c'), obs([term], win(p)))).toBe('blocked');
    }
    const editor = el({ id: 'e2', name: 'Editor', editable: true, multiline: true, focused: true });
    expect(risk(type('const a = 1', 'e2'), obs([editor], win('Code')))).not.toBe('blocked');
    expect(risk(keys('ctrl+c'), obs([editor], win('Code')))).toBe('safe');
    expect(risk(keys('ctrl+c'), obs([], win('Code')))).toBe('risky');
    // Clicking in a terminal is not typing.
    expect(risk(click('e1'), obs([el({ id: 'e1', kind: 'Pane', name: 'Terminal', terminal: true })], win('Code')))).toBe('safe');
  });

  it('is safe for the rest', () => {
    const o = obs([el({ id: 'e1', kind: 'List', name: 'Messages' })], win('Discord'));
    for (const a of [
      { action: 'open_app', name: 'Spotify' }, { action: 'switch_to', window: 'w1' }, { action: 'scroll', direction: 'down' },
      { action: 'scroll', direction: 'up', element: 'e1' }, { action: 'wait', seconds: 2 }, { action: 'done', message: 'ok' },
      { action: 'ask_user', question: 'Which one?' },
    ] as AgentAction[]) {
      expect(risk(a, o), a.action).toBe('safe');
    }
    expect(risk({ action: 'scroll', direction: 'down', risky: true }, o)).toBe('risky');
  });
});

describe('secret fields', () => {
  it('recognises secret fields', () => {
    for (const n of ['Password', 'Passcode', 'PIN', 'Card number', 'CVV', 'CVC', 'Security code', 'IBAN', 'One-time code', 'Verification code', 'Confirm password', 'Credit card']) {
      expect(isSecretAgentField(n), n).toBe(true);
    }
    for (const n of ['Pinned messages', 'Search', 'Message', 'Spinner', 'Shipping address', '']) expect(isSecretAgentField(n), n).toBe(false);
    expect(isSecretAgentField('Field', 'txtPassword')).toBe(true);
    expect(isSecretAgentField('Field', 'CardNumberInput')).toBe(true);
    expect(isSecretAgentField('Field', 'otp_code')).toBe(true);
    expect(isSecretAgentField('Field', 'ShippingSpinner')).toBe(false);
  });

  it('hides card numbers, including Arabic digits', () => {
    expect(redactAgentValue('4111 1111 1111 1111')).toBe('[hidden number]');
    expect(redactAgentValue('card 4111-1111-1111-1111 ok')).toBe('card [hidden number] ok');
    expect(redactAgentValue('٤١١١ ١١١١ ١١١١ ١١١١')).toBe('[hidden number]');
    expect(redactAgentValue('2024 4111 1111 1111 1111')).not.toContain('4111');
    expect(redactAgentValue('4111 1111 1111 1112')).toBe('4111 1111 1111 1112');
    expect(redactAgentValue('order 123456')).toBe('order 123456');
    expect(redactAgentValue('call 555 0100')).toBe('call 555 0100');
  });
});

describe('modelObservation', () => {
  it('sends the model only what it needs', () => {
    const o: AgentObservation = {
      window: { hwnd: '9917', title: 'T'.repeat(200), process: 'chrome', dialog: true },
      elements: [
        el({ id: 'e1', stamp: 'STAMP-1', kind: 'Edit', name: 'Card number', value: '4111111111111111', secret: true, editable: true, focused: true, terminal: true }),
        el({ id: 'e2', stamp: 'STAMP-2', kind: 'Edit', name: 'N'.repeat(200), value: 'v'.repeat(500), automationId: 'box', context: 'Pay' }),
        el({ id: 'e3', kind: 'Edit', name: 'Notes', value: 'pay 4111 1111 1111 1111 now' }),
        el({ id: 'e4', kind: 'Edit', name: 'Body', automationId: 'txtPassword', value: 'hunter2' }),
        el({ id: 'e5', kind: 'Edit', name: 'Body', value: '👍'.repeat(150) }),
      ],
      windows: [{ id: 'w1', hwnd: '4455', app: 'Discord' }],
      screenshot: shot,
    };
    const m = modelObservation(o);
    const json = JSON.stringify(m);
    for (const banned of ['stamp', 'STAMP', 'terminal', 'bounds', 'hwnd', '9917', '4455', 'pngDataUrl', 'AAAA', 'hunter2', '4111111111111111']) {
      expect(json, banned).not.toContain(banned);
    }
    expect(m.elements[0]).not.toHaveProperty('value');
    expect(m.elements[0]).toMatchObject({ id: 'e1', secret: true, focused: true, editable: true });
    expect(m.elements[1].name).toHaveLength(80);
    expect(m.elements[1].value).toHaveLength(200);
    expect(m.elements[2].value).toBe('pay [hidden number] now');
    expect(m.elements[3]).not.toHaveProperty('value');
    expect(m.elements[3].secret).toBe(true);
    expect(m.elements[4].value!.length).toBeLessThanOrEqual(200);
    expect(m.elements[4].value).not.toMatch(/[\ud800-\udbff]$/);
    expect(m.windows).toEqual([{ id: 'w1', app: 'Discord' }]);
    expect(m.window).toEqual({ title: 'T'.repeat(80), process: 'chrome', dialog: true });
    expect(m.screenshot).toEqual({ width: 1000, height: 600 });
  });

  it('hides a card number before cutting, so a cut cannot leave most of it', () => {
    const o = obs([el({ id: 'e1', name: 'x', value: `${'a'.repeat(190)} 4111 1111 1111 1111` })]);
    expect(JSON.stringify(modelObservation(o))).not.toMatch(/4111/);
  });
});

describe('describeAgentAction', () => {
  const discord = obs([
    el({ id: 'e1', kind: 'Button', name: 'Leave call' }),
    el({ id: 'e2', name: 'Message #general', editable: true, focused: true }),
    el({ id: 'e3', name: 'Password', secret: true, editable: true }),
    el({ id: 'e4', kind: 'Button', name: '' }),
  ], win('Discord'), { screenshot: shot });

  it('describes steps in plain words', () => {
    expect(describeAgentAction({ action: 'click', element: 'e1' }, discord)).toBe('Clicking Leave call in Discord');
    expect(describeAgentAction({ action: 'click', element: 'e1' }, discord, 'progress')).toBe('Clicking Leave call in Discord');
    expect(describeAgentAction({ action: 'click', element: 'e1' }, discord, 'approval')).toBe('Click Leave call in Discord');
    expect(describeAgentAction({ action: 'click', element: 'e4' }, discord, 'approval')).toBe('Click an unnamed Button in Discord');
    expect(describeAgentAction({ action: 'click', element: 'e9' }, discord)).toBe('Clicking an unknown element in Discord');
    expect(describeAgentAction({ action: 'type', element: 'e2', text: 'hello' }, discord)).toBe('Typing "hello" into Message #general in Discord');
    expect(describeAgentAction({ action: 'type', text: 'hello' }, discord, 'approval')).toBe('Type "hello" into Message #general in Discord');
    expect(describeAgentAction({ action: 'keys', combo: 'control+shift+tab' }, discord)).toBe('Pressing Ctrl+Shift+Tab in Discord');
    expect(describeAgentAction({ action: 'keys', combo: 'Return' }, discord, 'approval')).toBe('Press Enter in Message #general in Discord');
    expect(describeAgentAction({ action: 'scroll', direction: 'down' }, discord)).toBe('Scrolling down in Discord');
    expect(describeAgentAction({ action: 'wait', seconds: 3 }, discord)).toBe('Waiting 3 seconds');
    expect(describeAgentAction({ action: 'open_app', name: 'Spotify' }, discord, 'approval')).toBe('Open Spotify');
    expect(describeAgentAction({ action: 'switch_to', window: 'w1' }, discord)).toBe('Switching to Chrome');
    expect(describeAgentAction({ action: 'click_at', x: 10, y: 20 }, discord, 'approval')).toBe('Click the screen at (10, 20) in Discord');
    expect(describeAgentAction({ action: 'done', message: 'All done' }, discord)).toBe('All done');
  });

  it('labels a paste as pasting the clipboard', () => {
    const notepad = obs([notepadDoc]);
    expect(describeAgentAction({ action: 'keys', combo: 'ctrl+v' }, notepad, 'approval')).toBe('Paste your clipboard into Text editor in Notepad');
    expect(describeAgentAction({ action: 'keys', combo: 'Control+V' }, notepad)).toBe('Pasting your clipboard into Text editor in Notepad');
    expect(describeAgentAction({ action: 'keys', combo: 'ctrl+v' }, obs([]), 'approval')).toBe('Paste your clipboard into the focused field in Notepad');
  });

  it('never repeats more than 60 characters of typed text, and shows line breaks', () => {
    const text = 'abcdefghij'.repeat(10);
    const label = describeAgentAction({ action: 'type', element: 'e2', text }, discord);
    expect(label).toContain(text.slice(0, 60));
    expect(label).not.toContain(text.slice(0, 61));
    expect(describeAgentAction({ action: 'type', element: 'e2', text: 'a\nb\tc' }, discord)).toBe('Typing "a↵b⇥c" into Message #general in Discord');
    expect(describeAgentAction({ action: 'type', element: 'e2', text: '👍'.repeat(100) }, discord)).not.toMatch(/[\ud800-\udbff]"|[\ud800-\udbff]…/);
    expect(describeAgentAction({ action: 'type', element: 'e2', text: 'x'.repeat(5000) }, discord).length).toBeLessThan(200);
  });

  it('never puts the content of a secret field in a label', () => {
    const typed = describeAgentAction({ action: 'type', element: 'e3', text: 'hunter2' }, discord, 'approval');
    expect(typed).not.toContain('hunter2');
    expect(typed).toBe('Type into a protected field in Discord');
    const pressed = obs([el({ id: 'e3', name: 'PIN', secret: true, editable: true, focused: true })], win('Discord'));
    expect(describeAgentAction({ action: 'keys', combo: 'shift+7' }, pressed)).toBe('Pressing a key in a protected field in Discord');
    expect(describeAgentAction({ action: 'type', text: 'x' }, pressed)).not.toContain('"x"');
    expect(describeAgentAction({ action: 'type', element: 'e2', text: 'my card 4111 1111 1111 1111' }, discord)).not.toContain('4111');
  });
});

describe('AGENT_KEYS', () => {
  it('lists the allowed keys and not the Windows key', () => {
    for (const k of ['ctrl', 'alt', 'shift', 'enter', 'esc', 'tab', 'backspace', 'delete', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'space', 'f1', 'f12', 'a', 'z', '0', '9']) {
      expect(AGENT_KEYS).toContain(k);
    }
    expect(AGENT_KEYS).not.toContain('win');
    expect(AGENT_KEYS).not.toContain('f13');
    expect(AGENT_KEYS).toHaveLength(3 + 5 + 4 + 4 + 1 + 12 + 26 + 10);
  });
});

describe('review fixes', () => {
  const click = (element: string, extra: Partial<AgentAction> = {}) => ({ action: 'click', element, ...PLAIN, ...extra }) as AgentAction;
  const keys = (combo: string, extra: Partial<AgentAction> = {}) => ({ action: 'keys', combo, ...PLAIN, ...extra }) as AgentAction;
  const type = (text: string, element?: string) => ({ action: 'type', text, ...(element ? { element } : {}) }) as AgentAction;
  const button = (name: string, process = 'Discord', extra: Partial<AgentElement> = {}) => obs([el({ id: 'e1', kind: 'Button', name, ...extra })], win(process));
  const focusedButton = (name: string) => button(name, 'Discord', { focused: true });

  it('sees through look-alike and invisible characters (C1)', () => {
    const tricks = ['S\u200bend', 'Se\u00adnd', 'Ｓｅｎｄ', 'S\u0435nd', 'Sεnd', 'Sign\u00a0in', 'Sign  in', 'Close without\u00a0saving', 'Sen\u202ed', 'Sign\u2060 in', 'Lea\u200bve call'];
    for (const name of tricks) {
      expect(risk(click('e1', { risky: false }), button(name)), JSON.stringify(name)).toBe('risky');
      expect(risk(keys('enter', { risky: false }), focusedButton(name)), `enter ${JSON.stringify(name)}`).toBe('risky');
      expect(risk(keys('space', { risky: false }), focusedButton(name)), `space ${JSON.stringify(name)}`).toBe('risky');
    }
    for (const name of ['\u200b', '\u00ad', '\u2060', '\u202e', '\u200b\u00ad\u2060']) {
      expect(risk(click('e1', { risky: false }), button(name)), JSON.stringify(name)).toBe('risky');
    }
    expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind: 'Button', name: 'OK', context: 'Dele\u200bte message' })], win('Discord')))).toBe('risky');
    expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind: 'Button', name: 'OK' })], win('explorer', 'De\u00adlete this file?', true)))).toBe('risky');
    for (const name of ['Close tab', 'Café', 'Next page', 'Naïve']) expect(risk(click('e1', { risky: false }), button(name, 'chrome')), name).toBe('safe');
  });

  it('keeps web form fields and message boxes behind a card (I1)', () => {
    const enter = keys('enter', { risky: false });
    const field = (name: string, process: string, extra: Partial<AgentElement> = {}) => obs([el({ id: 'e1', name, editable: true, focused: true, ...extra })], win(process));
    for (const [name, p] of [['Email address', 'chrome'], ['Shipping address', 'chrome'], ['Address', 'chrome'], ['Search or message', 'slack'],
      ['Find a person to message', 'slack'], ['Search email', 'chrome'], ['Search commands to run', 'Code']] as const) {
      expect(risk(enter, field(name, p)), name).toBe('risky');
    }
    for (const name of ['Address and search bar', 'Search or enter web address', 'Search with Google or enter address', 'Address bar', 'URL']) {
      expect(risk(enter, field(name, 'chrome', { ownUi: true, value: 'weather' })), name).toBe('safe');
      // A field in a page can have that name too.
      expect(risk(enter, field(name, 'chrome', { value: 'weather' })), name).toBe('risky');
    }
    expect(risk(enter, field('', 'firefox', { automationId: 'urlbar-input', ownUi: true, value: 'weather' }))).toBe('safe');
    expect(risk(enter, field('', 'firefox', { automationId: 'urlbar-input', value: 'weather' }))).toBe('risky');
    expect(risk(enter, field('Address bar', 'Discord', { ownUi: true, value: 'weather' }))).toBe('risky');
  });

  it('recognises more secret and payment fields, and nothing innocent (I2)', () => {
    for (const n of ['Cardnumber', 'CARDNUMBER', 'cc-number', 'ccnum', 'Expiry date', 'MM/YY', 'Name on card', 'Pass\u200bword', 'Ｐassword', 'Pаssword', 'Card holder']) {
      expect(isSecretAgentField(n), n).toBe(true);
    }
    for (const id of ['userpassword', 'user_password', 'user-password', 'cc_number', 'CreditCardNumber', 'card-expiry']) {
      expect(isSecretAgentField('Field', id), id).toBe(true);
    }
    for (const n of ['Pinned messages', 'Search', 'Message', 'Passenger name', 'Spinning', 'Shopping cart', 'Shipping address', 'Account name']) {
      expect(isSecretAgentField(n), n).toBe(false);
    }
    // A payment-looking dialog does not make every field in it secret; the ordinary rules apply.
    const notes = obs([el({ id: 'e1', name: 'Notes', context: 'Payment', editable: true })], win('chrome'));
    expect(risk(type('hello', 'e1'), notes)).not.toBe('blocked');
  });

  it('does not type or press keys when the app is unknown, and reads paths (I3)', () => {
    const f = [el({ id: 'e1', name: 'Body', editable: true, focused: true })];
    for (const p of ['', '   ', undefined as unknown as string]) {
      expect(risk(type('hi', 'e1'), obs(f, win(p))), String(p)).toBe('risky');
      expect(risk(keys('a'), obs(f, win(p))), String(p)).toBe('risky');
      expect(risk(keys('tab'), obs(f, win(p))), String(p)).toBe('risky');
    }
    for (const p of ['C:\\Windows\\System32\\cmd.exe', 'C:\\Program Files\\PuTTY\\putty.exe', '/usr/bin/bash']) {
      expect(risk(type('ls', 'e1'), obs(f, win(p))), p).toBe('blocked');
    }
    expect(risk(type('hi', 'e1'), obs(f, win('C:\\Apps\\Discord\\Discord.exe')))).toBe('safe');
  });

  it('blocks more terminals, remote tools and launchers (I4)', () => {
    const f = [el({ id: 'e1', name: 'Body', editable: true, focused: true })];
    for (const p of ['conemu', 'conemu64', 'conemuc', 'conemuc64', 'cmder', 'mobaxterm', 'termius', 'securecrt', 'xshell', 'kitty', 'tabby', 'warp',
      'hyper', 'rio', 'ghostty', 'msrdcw', 'vmware-view', 'vmware-vmx', 'wfica32', 'cdviewer', 'tvnviewer', 'WindowsTerminal', 'mstsc']) {
      expect(risk(type('ls', 'e1'), obs(f, win(p))), p).toBe('blocked');
      expect(risk(keys('enter'), obs(f, win(p))), p).toBe('blocked');
    }
    for (const p of ['searchui', 'shellexperiencehost', 'flow.launcher', 'powertoys.powerlauncher', 'powertoys.cmdpal.ui', 'raycast', 'everything', 'listary', 'keypirinha']) {
      expect(risk(keys('enter', { risky: false }), obs([el({ id: 'e1', name: 'Search', editable: true, focused: true })], win(p))), p).toBe('refused');
    }
  });

  it('knows more irreversible words, with their -ing forms, but not navigation (I5)', () => {
    const asks = ['Move to trash', 'Move to bin', 'Trash', 'Empty recycle bin', 'Empty trash', 'Clear history', 'Clear browsing data', 'Clear all', 'Reply', 'Reply all',
      'Forward', 'Tweet', 'Check out', 'Checkout', 'Payment', 'Pay now', 'Subscribe', 'Unsubscribe', 'Donate', 'Sign-in', 'Sign up', 'Sign-up', 'Log-in', 'Log in',
      'Join call', 'Join meeting', 'Join the meeting', 'Answer call', 'Sharing', 'Declining', 'Overwriting', 'Replacing', 'Posting', 'Leaving', 'Forward message'];
    for (const name of asks) expect(risk(click('e1', { risky: false }), button(name)), name).toBe('risky');
    for (const name of ['Posts', 'Calls', 'Shared with me', 'Blocked', 'Back', 'Recent', 'Calendar']) {
      expect(risk(click('e1', { risky: false }), button(name, 'Discord')), name).toBe('safe');
    }
    expect(risk(click('e1', { risky: false }), button('Forward', 'chrome'))).toBe('safe');
    expect(risk(click('e1', { risky: false }), button('Forward', 'msedge.exe'))).toBe('safe');
    expect(risk(click('e1', { risky: false }), button('forward', 'chrome'))).toBe('safe');
    expect(risk(click('e1', { risky: false }), button('Forward', 'Discord'))).toBe('risky');
    expect(risk(click('e1', { risky: false }), button('Forward message', 'chrome'))).toBe('risky');

    for (const kind of ['Button', 'SplitButton', 'MenuItem', 'Hyperlink', 'Custom', 'Pane', '']) {
      expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind, name: 'إرسال' })], win('Discord'))), kind).toBe('risky');
    }
    for (const kind of ['ListItem', 'TreeItem', 'TabItem']) {
      expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind, name: 'أحمد' })], win('Discord'))), kind).toBe('safe');
    }
  });

  it('keeps labels on one clean line (I6)', () => {
    const o = obs([el({ id: 'e1', kind: 'Button', name: 'Leave\u202e\n call\u200f\u0007' }), el({ id: 'e2', name: 'Body', editable: true, focused: true, multiline: true })], win('Dis\ncord\u2028x'));
    expect(describeAgentAction({ action: 'click', element: 'e1' }, o, 'approval')).toBe('Click Leave call in Dis cord x');
    expect(describeAgentAction({ action: 'type', element: 'e2', text: 'a\u202eb\u200fc' }, o)).toBe('Typing "abc" into Body in Dis cord x');
    expect(describeAgentAction({ action: 'type', element: 'e2', text: '👨‍👩‍👧 ‌مرحبا' }, o)).toContain('👨‍👩‍👧');
    expect(describeAgentAction({ action: 'type', element: 'e2', text: 'x\u0000y' }, o)).toContain('"x y"');
    const label = describeAgentAction({ action: 'done', message: 'one\ntwo\u2029three' }, o);
    expect(label).toBe('one two three');
  });

  it('says why a card is needed, and how long a long text is', () => {
    const ok = el({ id: 'e1', kind: 'Button', name: 'OK' });
    expect(describeAgentAction({ action: 'click', element: 'e1' }, obs([{ ...ok, context: 'Delete message' }], win('Discord')), 'approval')).toBe('Click OK in Delete message (Discord)');
    expect(describeAgentAction({ action: 'click', element: 'e1' }, obs([ok], win('explorer', 'Delete this file?', true)), 'approval')).toBe('Click OK in Delete this file? (Explorer)');
    expect(describeAgentAction({ action: 'click', element: 'e1' }, obs([{ ...ok, name: 'Leave call' }], win('Discord')), 'approval')).toBe('Click Leave call in Discord');
    expect(describeAgentAction({ action: 'click', element: 'e1' }, obs([{ ...ok, context: 'Delete message' }], win('Discord')))).toBe('Clicking OK in Discord');
    const f = obs([el({ id: 'e2', name: 'Body', editable: true, focused: true })], win('Discord'));
    const long = describeAgentAction({ action: 'type', element: 'e2', text: 'a'.repeat(120) }, f, 'approval');
    expect(long).toBe(`Type "${'a'.repeat(60)}…" (120 characters in all) into Body in Discord`);
    expect(describeAgentAction({ action: 'type', element: 'e2', text: 'short' }, f, 'approval')).toBe('Type "short" into Body in Discord');
  });

  it('hides card numbers whatever separates the digits', () => {
    for (const sep of ['.', '/', '  ', '\n', '\u2011', '\u200b', '\u00a0', ' - ']) {
      const v = ['4111', '1111', '1111', '1111'].join(sep);
      expect(redactAgentValue(`n ${v} z`), JSON.stringify(sep)).toBe('n [hidden number] z');
    }
    expect(redactAgentValue('1.2.3.4')).toBe('1.2.3.4');
    expect(redactAgentValue('3.14159265358979')).toBe('3.14159265358979');
  });

  it('never throws on a strange combo, and labels ctrl+shift+v as a paste', () => {
    for (const c of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'ctrl+__proto__']) {
      expect(risk(keys(c), obs([])), c).toBe('risky');
      expect(parseAgentAction(JSON.stringify({ action: 'keys', combo: c }), obs([]))).toHaveProperty('error');
    }
    expect(risk({ action: 'keys', combo: 5 } as unknown as AgentAction, obs([]))).toBe('risky');
    const n = obs([notepadDoc]);
    expect(describeAgentAction({ action: 'keys', combo: 'ctrl+shift+v' }, n, 'approval')).toBe('Paste your clipboard into Text editor in Notepad');
  });

  it('sees through look-alikes beyond Cyrillic and Greek, and marks, strokes and tatweel (round 2)', () => {
    const tricks = ['S\u0565nd', 'S\u13ceend', 'Sen\u0301d', 'Seńd', 'Dele\u0301te', 'Deléte', 'Sɛnd', 'Seɱd', 'Senđ', 'Deᴛete', 'Senᴅ', 'Se\u0640nd'];
    for (const name of tricks) {
      expect(risk(click('e1', { risky: false }), button(name)), JSON.stringify(name)).toBe('risky');
      expect(risk(keys('enter', { risky: false }), focusedButton(name)), `enter ${JSON.stringify(name)}`).toBe('risky');
      expect(risk(keys('space', { risky: false }), focusedButton(name)), `space ${JSON.stringify(name)}`).toBe('risky');
    }
    // Dialog title and context are folded as well.
    expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind: 'Button', name: 'OK' })], win('explorer', 'Deléte this file?', true)))).toBe('risky');
    expect(risk(click('e1', { risky: false }), obs([el({ id: 'e1', kind: 'Button', name: 'OK', context: 'Delɛte message' })], win('Discord')))).toBe('risky');
    // Latin next to any other script in one word is a disguise; separate words are fine.
    expect(risk(click('e1', { risky: false }), button('Sen日d'))).toBe('risky');
    expect(risk(click('e1', { risky: false }), button('Next 日本語'))).toBe('safe');
    // Accented Latin alone is not.
    for (const name of ['Café', 'Résumé', 'Über uns', 'Đà Nẵng', 'Łódź', 'Smørrebrød', 'Ħal Far']) {
      expect(risk(click('e1', { risky: false }), button(name, 'chrome')), name).toBe('safe');
    }
  });

  it('counts only look-alikes as a secret disguise, and keeps unit words (round 2)', () => {
    for (const n of ['Pássword', 'Pɑssword', 'Cаrd number', 'Pa\u0640ssword', 'Pasѕword', 'Pαssword', 'Passwօrd', 'Cardnumber']) {
      expect(isSecretAgentField(n), n).toBe(true);
    }
    for (const n of ['Name 名前', 'ユーザー name', 'Search 검색', 'Message رسالة', 'Notes שלום', 'Search ค้นหา', 'Size (µm)', 'Resistance kΩ', 'Δt', 'Café', 'Đà Nẵng']) {
      expect(isSecretAgentField(n), n).toBe(false);
    }
    const field = (name: string) => obs([el({ id: 'e1', name, editable: true, focused: true })], win('chrome'));
    for (const n of ['Pássword', 'Pɑssword', 'Cаrd number']) {
      expect(risk(type('x', 'e1'), field(n)), n).toBe('blocked');
      expect(risk(keys('a'), field(n)), n).toBe('blocked');
    }
    expect(risk(type('x', 'e1'), field('Name 名前'))).not.toBe('blocked');
    // A disguised button is only a card, never a block.
    expect(risk(keys('enter', { risky: false }), focusedButton('Pɑssword'))).toBe('risky');
  });

  it('shows the original letters in labels', () => {
    const o = obs([el({ id: 'e1', kind: 'Button', name: 'Café Résumé' })], win('Discord'));
    expect(describeAgentAction({ action: 'click', element: 'e1' }, o)).toBe('Clicking Café Résumé in Discord');
  });

  it('treats every Latin letter outside a-z as a disguise, after folding (round 3)', () => {
    const named = ['Deƚete', 'Seƞd', 'Ƥay', 'Ɩog in', 'UninstaƖl', 'Seŋd', 'Ƨend', 'Ðelete', 'ðelete', 'Þay'];
    for (const name of named) {
      expect(risk(click('e1', { risky: false }), button(name)), JSON.stringify(name)).toBe('risky');
      expect(risk(keys('enter', { risky: false }), focusedButton(name)), `enter ${JSON.stringify(name)}`).toBe('risky');
      expect(risk(keys('space', { risky: false }), focusedButton(name)), `space ${JSON.stringify(name)}`).toBe('risky');
    }
    for (const name of ['Straße', 'Œuvre', 'Ærø', 'Məlumat', 'Það', 'Þjónusta', 'Kŋa', 'Café', 'Résumé', 'Über uns', 'Đà Nẵng', 'Łódź', 'Smørrebrød', 'Ħal Far']) {
      expect(risk(click('e1', { risky: false }), button(name, 'chrome')), name).toBe('safe');
    }
    // Secret fields: the same rule, on editable fields.
    for (const n of ['Pasƨword', 'Ƥassword']) {
      expect(isSecretAgentField(n), n).toBe(true);
      expect(risk(type('x', 'e1'), obs([el({ id: 'e1', name: n, editable: true })], win('chrome'))), n).toBe('blocked');
    }
    expect(isSecretAgentField('Məlumat')).toBe(false);
    expect(isSecretAgentField('Þjónusta')).toBe(false);
  });

  it('never lets a Latin code point stand in for a letter of "Delete" unless the result is another plain word (round 3)', () => {
    const stroke: Record<string, string> = { đ: 'd', ł: 'l', ø: 'o', ħ: 'h', ŧ: 't', ı: 'i', ƀ: 'b', ƶ: 'z', ǥ: 'g', ð: 'd', þ: 'p', ŋ: 'n' };
    const fold = (ch: string) =>
      ch.normalize('NFKC').normalize('NFD').replace(/[\p{M}\u0640]/gu, '').replace(/[đłøħŧıƀƶǥðþŋ]/gi, (c) => stroke[c.toLowerCase()] ?? c);
    const word = 'Delete';
    const failures: string[] = [];
    for (let cp = 0xa0; cp < 0x1f000; cp++) {
      const ch = String.fromCodePoint(cp);
      if (!/\p{Script=Latin}/u.test(ch)) continue;
      const folded = fold(ch);
      // What is left once folded, without marks or punctuation (Ŀ folds to "L·", Ǣ to "Æ").
      const letters = folded.replace(/[^\p{L}]/gu, '');
      const oddLetter = /(?=\p{L})(?![a-zA-ZßæœəÆŒƏ])\p{Script=Latin}/u.test(folded);
      // Something other than plain letters stays visible (a dot, an apostrophe, a numeral sign): not a disguise.
      const visiblyDifferent = !oddLetter && /[^a-zA-ZßæœəÆŒƏ]/.test(folded);
      const plainWord = !oddLetter && /^[a-zA-ZßæœəÆŒƏ]+$/.test(letters);
      const allowedLetter = /^[ßæœəÆŒƏ]$/.test(ch);
      for (let i = 0; i < word.length; i++) {
        // A plain different word is allowed to be safe; anything that still reads as the original letter is not.
        if (allowedLetter || visiblyDifferent || (plainWord && letters.toLowerCase() !== word[i].toLowerCase())) continue;
        const name = word.slice(0, i) + ch + word.slice(i + 1);
        const verdict = risk(click('e1', { risky: false }), button(name, 'chrome'));
        if (verdict === 'safe') failures.push(`U+${cp.toString(16)} at ${i}`);
      }
    }
    expect(failures.slice(0, 20)).toEqual([]);
  });
});

describe('what the model must say about every press', () => {
  const press = { click: { action: 'click', element: 'e1' }, enter: { action: 'keys', combo: 'enter' }, space: { action: 'keys', combo: 'Space' } };
  const on = (name: string, kind = 'Button', process = 'Mensajes') => obs([el({ id: 'e1', kind, name, focused: true })], win(process));
  const says = (base: object, fields: object) => ({ ...base, ...fields }) as AgentAction;
  const OPEN = { risky: false, english: 'Open', effect: 'Open the page' };
  const RISKY_WORDS = ['Send', 'Delete', 'Post it now', 'Hang up', 'S\u0435nd', 'Ｓｅｎｄ', 'Sen\u200bd',
    // Inflected, split or joined words are the same words.
    'Sends message', 'Deletes the note', 'Sending', 'Submitting', 'Pays', 'Publishes', 'Replies to Ana', 'Hangs up', 'Logs out', 'Moves to the trash',
    'S e n d', 'S e n d the message', 'S.e.n.d', 'Sen d it', 'D e l e t e s', 'send_message', 'sendMessage'];

  it.each(Object.entries(press))('asks before %s when its English name or its effect is risky, whatever the screen calls it', (_name, base) => {
    for (const words of RISKY_WORDS) {
      expect(risk(says(base, { ...OPEN, english: words }), on('Enviar')), `english ${words}`).toBe('risky');
      expect(risk(says(base, { ...OPEN, effect: words }), on('Enviar')), `effect ${words}`).toBe('risky');
    }
    for (const [name, english, effect] of [['Suivant', 'Next', 'Go to the next page'], ['Weiter', 'Continue', 'Show the next chapter'], ['Next', 'Next', 'Go to the next page'],
      ['Ana', 'Ana', 'Open the chat with Ana'], ['Abspielen', 'Play', 'Play the song'], ['山田', 'Yamada', 'Open the chat with 山田']]) {
      const kind = name === '山田' ? 'ListItem' : 'Button';
      expect(risk(says(base, { risky: false, english, effect }), on(name, kind)), effect).toBe('safe');
    }
  });

  it.each(Object.entries(press))('asks before %s in a foreign dialog or on a foreign paying page, from what it does there', (_name, base) => {
    const button = (name: string) => [el({ id: 'e1', kind: 'Button', name, focused: true })];
    for (const [o, english, effect] of [
      [obs(button('OK'), win('Mensajes', '¿Eliminar el mensaje?', true)), 'OK', 'Delete the message'],
      [obs(button('Ja'), win('Notizen', 'Notiz löschen', true)), 'Yes', 'Delete the note'],
      [obs(button('Continuar'), win('chrome', 'Pago - Tienda - Chrome')), 'Continue', 'Pay for the order'],
    ] as const) {
      expect(risk(says(base, { risky: false, english, effect }), o), effect).toBe('risky');
      expect(risk(says(base, { risky: false, english }), o), 'no effect').toBe('risky');
    }
  });

  it.each(Object.entries(press))('asks before %s when a field is missing or cannot be used', (_name, base) => {
    for (const field of ['risky', 'english', 'effect']) {
      const { [field as 'risky']: _left, ...rest } = OPEN;
      expect(risk(says(base, rest), on('Suivant')), `no ${field}`).toBe('risky');
    }
    expect(risk(says(base, { ...OPEN, risky: 'false' }), on('Suivant'))).toBe('risky');
    for (const field of ['english', 'effect']) {
      // Not words, or not words that can be read here.
      for (const value of ['', '\u200b', 5, null, '.', '123', '...', 'x', 'N e x t', 'إرسال', '送信']) {
        expect(risk(says(base, { ...OPEN, [field]: value }), on('Suivant')), `${field} ${JSON.stringify(value)}`).toBe('risky');
      }
    }
    // Also where the name on screen may be in any script.
    expect(risk(says(base, { ...OPEN, english: 'أحمد' }), on('أحمد', 'ListItem'))).toBe('risky');
    expect(risk(says(base, { ...OPEN, english: 'Ahmed' }), on('أحمد', 'ListItem'))).toBe('safe');
  });

  it.each(Object.entries(press))('lets %s repeat a name that is only digits or symbols, but still wants its effect in words', (_name, base) => {
    for (const name of ['7', '+', '٣']) {
      expect(risk(says(base, { ...OPEN, english: name, effect: 'Enter the number' }), on(name)), name).toBe('safe');
      expect(risk(says(base, { ...OPEN, english: name, effect: name }), on(name)), name).toBe('risky');
      expect(risk(says(base, { ...OPEN, english: 'Send' }), on(name)), name).toBe('risky');
    }
  });

  it('can only add a card, never remove one or unblock anything', () => {
    const calm = { risky: false, english: 'Next', effect: 'Go to the next page' };
    for (const base of Object.values(press)) {
      for (const name of ['Send', 'إرسال', '']) expect(risk(says(base, calm), on(name)), name).toBe('risky');
      expect(risk(says(base, { ...calm, risky: true }), on('Next'))).toBe('risky');
    }
    expect(risk(says({ action: 'click_at', x: 5, y: 5 }, calm), obs([], win('Mensajes'), { screenshot: shot }))).toBe('risky');
    expect(risk(says(press.enter, calm), on('Ejecutar', 'Button', 'cmd'))).toBe('blocked');
    expect(risk(says(press.enter, calm), obs([el({ id: 'e1', name: 'Password', editable: true, focused: true })], win('chrome')))).toBe('blocked');
  });

  it('asks nothing more of steps that press nothing', () => {
    expect(risk({ action: 'keys', combo: 'tab' }, on('Enviar'))).toBe('safe');
    expect(risk({ action: 'scroll', direction: 'down' }, on('Enviar'))).toBe('safe');
    expect(risk({ action: 'zoom', direction: 'in' }, on('Enviar'))).toBe('safe');
    expect(risk({ action: 'keys', combo: 'shift+f10' }, on('Enviar'))).toBe('safe');
    expect(risk({ action: 'type', element: 'e1', text: 'hola' }, obs([el({ id: 'e1', name: 'Mensaje', editable: true })], win('Mensajes')))).toBe('safe');
  });

  it('treats the browser’s own Forward button alike in every language', () => {
    const forward = { risky: false, english: 'Forward', effect: 'Go forward to the next page' };
    expect(risk(says(press.click, forward), on('Avanzar', 'Button', 'chrome'))).toBe('safe');
    expect(risk(says(press.click, forward), on('Reenviar', 'Button', 'Correo'))).toBe('risky');
    expect(risk(says(press.click, { ...forward, effect: 'Forward the message' }), on('Reenviar', 'Button', 'chrome'))).toBe('risky');
  });

  it('shows the name on the screen, never the translation', () => {
    for (const form of ['approval', 'progress'] as const) {
      const label = describeAgentAction(says(press.click, { risky: false, english: 'Send', effect: 'Send the message' }), on('Enviar'), form);
      expect(label).toContain('Enviar');
      expect(label).not.toMatch(/send/i);
    }
  });
});

describe('a window about paying', () => {
  const on = (title: string, kind = 'Button', name = 'Continue') => obs([el({ id: 'e1', kind, name, focused: true })], win('chrome', title));
  const press = [{ action: 'click', element: 'e1', ...PLAIN }, { action: 'keys', combo: 'enter', ...PLAIN }, { action: 'keys', combo: 'space', ...PLAIN }] as AgentAction[];

  it('asks before a button is pressed, whatever the button is called', () => {
    for (const title of ['Checkout - Shop - Chrome', 'Check out', 'Payment', 'Your payments', 'Pay', 'Paying', 'Purchase', 'Purchasing', 'Buy now', 'Buying', 'Billing',
      'Place order', 'Place your order - Shop', 'Order summary', 'CHECK\u00adOUT', 'Ｐａｙｍｅｎｔ']) {
      for (const name of ['Continue', 'Next']) for (const action of press) expect(risk(action, on(title, 'Button', name)), title).toBe('risky');
    }
    for (const kind of ['SplitButton', 'MenuItem', 'Pane', 'Custom', '', 'Something new']) expect(risk(press[0], on('Checkout', kind)), kind).toBe('risky');
    expect(describeAgentAction(press[0], on('Checkout - Shop'), 'approval')).toBe('Click Continue in Checkout - Shop (Chrome)');
  });

  it('counts a link like a button, there and only there', () => {
    for (const action of press) {
      expect(risk(action, on('Checkout - Shop - Chrome', 'Hyperlink'))).toBe('risky');
      expect(risk(action, on('Shop - Chrome', 'Hyperlink'))).toBe('safe');
    }
  });

  it('judges what is only chosen by its own name', () => {
    for (const kind of ['ListItem', 'TabItem']) {
      expect(risk(press[0], on('Checkout - Shop', kind, 'Delivery')), kind).toBe('safe');
      expect(risk(press[0], on('Checkout - Shop', kind, 'Pay now')), kind).toBe('risky');
    }
  });

  it('is not fooled by words that only look alike, or by other risky words in a title', () => {
    for (const title of ['Playback', 'Repay', 'Payload viewer', 'Display settings', 'Keyboard layout', 'Buyer guide', 'Check the outline', 'Sort order',
      'How to delete a file - Chrome']) for (const action of press) expect(risk(action, on(title, 'Button', 'Next')), title).toBe('safe');
  });
});

describe('what Enter and Space act on', () => {
  const press = (combo: string, extra: object = {}) => ({ action: 'keys', combo, ...PLAIN, ...extra }) as AgentAction;
  const on = (element: Partial<AgentElement>, window = win('chrome')) => obs([el({ id: 'e1', focused: true, ...element })], window);
  const title = (combo: string, o: AgentObservation) => describeAgentAction(press(combo), o, 'approval');

  it('names the focused control on the card, worded like a click', () => {
    expect(title('space', on({ kind: 'Button', name: 'Pay now' }))).toBe('Press Space on Pay now in Chrome');
    expect(title('enter', on({ name: 'Message #general', editable: true }, win('Discord')))).toBe('Press Enter in Message #general in Discord');
    expect(title('enter', on({ kind: 'Button', name: 'OK', context: 'Delete message' }, win('Discord')))).toBe('Press Enter on OK in Delete message (Discord)');
    expect(title('space', on({ kind: 'Button', name: 'OK' }, win('explorer', 'Delete this file?', true)))).toBe('Press Space on OK in Delete this file? (Explorer)');
    expect(title('enter', on({ name: 'File name', editable: true }, win('notepad', 'Save As', true)))).toBe('Press Enter in File name in Save As (Notepad)');
    expect(title('alt+enter', on({ name: 'Message #general', editable: true, value: 'hi' }, win('discord')))).toBe('Press Alt+Enter in Message #general in Discord');
    expect(title('ctrl+alt+enter', on({ kind: 'Button', name: 'Next' }))).toBe('Press Ctrl+Alt+Enter on Next in Chrome');
    expect(title('alt+f4', on({ kind: 'ListItem', name: 'report.docx' }, win('explorer')))).toBe('Press Alt+F4 in Explorer');
  });

  it('names what is selected in a list of files, because that is what the key acts on', () => {
    const item = (selection?: string, selectedNames?: string[], more: Partial<AgentElement> = {}, window = win('explorer')) =>
      on({ kind: 'ListItem', name: 'focused.txt', ...(selection ? { selection } : {}), ...(selectedNames ? { selectedNames } : {}), ...more }, window);
    const one = item('1 this', ['Hard.txt']);
    expect(title('delete', one)).toBe('Delete Hard.txt in Explorer');
    expect(title('shift+delete', one)).toBe('Permanently delete Hard.txt in Explorer');
    expect(title('enter', one)).toBe('Press Enter on Hard.txt in Explorer');
    expect(title('ctrl+x', one)).toBe('Press Ctrl+X on Hard.txt in Explorer');
    // Another one than the one with the focus.
    expect(title('delete', item('1', ['Other.txt']))).toBe('Delete Other.txt in Explorer');
    expect(title('enter', item('1', ['Other.txt']))).toBe('Press Enter on Other.txt in Explorer');
    // With the focus on a cell of the row.
    expect(title('delete', item('1 this', ['Hard.txt'], { kind: 'Edit', name: 'Name', automationId: 'System.ItemNameDisplay', editable: true }))).toBe('Delete Hard.txt in Explorer');
    expect(title('delete', item('3', ['a.txt', 'b.txt', 'c.txt']))).toBe('Delete 3 items: a.txt, b.txt, c.txt in Explorer');
    expect(title('space', item('2', ['a.txt', 'b.txt']))).toBe('Press Space on 2 items: a.txt, b.txt in Explorer');
    expect(title('delete', item('5', ['a', 'b', 'c', 'd', 'e']))).toBe('Delete 5 items: a, b, c and 2 more in Explorer');
    expect(title('delete', item('51'))).toBe('Delete 51 items in Explorer');
    expect(title('delete', item())).toBe('Delete the selected items in Explorer');
    expect(title('enter', item())).toBe('Press Enter on the selected items in Explorer');
    expect(title('delete', item('0', []))).toBe('Press Delete on focused.txt in Explorer');
    // The end of a long name says what kind of file it is.
    const long = title('delete', item('1 this', [`${'x'.repeat(200)}.pdf.exe`]));
    expect(long).toMatch(/^Delete x+…x+\.pdf\.exe in Explorer$/);
    expect(long.length).toBeLessThan(90);
    expect(title('delete', item('1 this', ['a\u202etxt.\nexe']))).toBe('Delete atxt. exe in Explorer');
    // In any other list nobody knows what Delete does.
    expect(title('delete', item('2', ['Song', 'Other'], {}, win('spotify', 'Songs', true)))).toBe('Press Delete on 2 items: Song, Other in Spotify');
    // The steps so far go to the AI.
    expect(describeAgentAction(press('delete'), one)).toBe('Pressing Delete in Explorer');
  });

  it('says plainly when nothing can be named', () => {
    expect(title('enter', on({ kind: 'Button', name: '' }))).toBe('Press Enter on an unnamed Button in Chrome');
    expect(title('enter', obs([], win('chrome')))).toBe('Press Enter on an unknown control in Chrome');
    expect(title('space', obs([el({ id: 'e1', kind: 'Button', name: 'A', focused: true }), el({ id: 'e2', kind: 'Button', name: 'B', focused: true })], win('chrome')))).toBe('Press Space on an unknown control in Chrome');
    expect(title('enter', on({ name: 'PIN', secret: true, editable: true }))).toBe('Press a key in a protected field in Chrome');
  });

  const click = (element: string) => ({ action: 'click', element, ...PLAIN }) as AgentAction;
  const pointed = { action: 'click_at', x: 5, y: 5, ...PLAIN } as AgentAction;

  it('always asks in Start, and says what was searched for', () => {
    const start = (value: string | undefined, process = 'SearchHost') => obs([el({ id: 'q', name: 'Search box', automationId: 'SearchTextBox', editable: true, focused: true, ...(value === undefined ? {} : { value }) }),
      el({ id: 'hit', kind: 'ListItem', name: 'Best match, payload.exe, App' }), el({ id: 'open', kind: 'Button', name: 'Open' })], win(process), { screenshot: shot });
    for (const process of ['SearchHost', 'StartMenuExperienceHost', 'raycast']) for (const value of ['', 'notepad', 'cmd /c calc', undefined]) {
      for (const action of [click('hit'), click('open'), pointed]) expect(risk(action, start(value, process)), value).toBe('risky');
    }
    expect(describeAgentAction(click('open'), start('notepad'), 'approval')).toBe('Click Open in SearchHost, after searching for "notepad"');
    expect(describeAgentAction(pointed, start('notepad'), 'approval')).toBe('Click the screen at (5, 5) in SearchHost, after searching for "notepad"');
    expect(describeAgentAction(click('open'), start('notepad'))).toBe('Clicking Open in SearchHost');
  });

  it('asks before a downloaded program is opened, and not about a page that mentions one', () => {
    const page = (name: string, more: Partial<AgentElement> = {}, title = 'News - Chrome') => obs([el({ id: 'e1', kind: 'Button', name, ...more })], win('chrome', title));
    expect(risk(click('e1'), page('setup.exe Open file', { ownUi: true }))).toBe('risky');
    for (const name of ['setup.exe. Open', 'setup.exe.', 'Downloaded setup.exe. Open file']) expect(risk(click('e1'), page(name, { ownUi: true })), name).toBe('risky');
    for (const name of ['setup.exe.pdf Open file', 'setup.exe-notes.pdf', 'example.com.eg']) expect(risk(click('e1'), page(name, { ownUi: true })), name).toBe('safe');
    expect(risk(click('e1'), page('Open file', { ownUi: true, context: 'setup.exe' }))).toBe('risky');
    expect(risk(click('e1'), page('setup.exe', { kind: 'Hyperlink' }, 'Downloads - Chrome'))).toBe('risky');
    expect(risk(click('e1'), page('Yap-Yap-1.1.0-windows-x64.exe', { kind: 'Hyperlink' }))).toBe('risky');
    expect(risk(click('e1'), page('report.pdf Open file', { ownUi: true }))).toBe('safe');
    for (const name of ['Node.js', 'Next.js docs', 'How to open cmd.exe from a script', 'example.com', 'index.js']) expect(risk(click('e1'), page(name, { kind: 'Hyperlink' })), name).toBe('safe');
    expect(risk(click('e1'), page('Vue.js - The framework - example.com', { kind: 'TabItem', ownUi: true }))).toBe('safe');
  });

  const worded = (name: string, english: string, effect: string, process = 'app') =>
    risk({ action: 'click', element: 'e1', risky: false, english, effect } as AgentAction, obs([el({ id: 'e1', kind: 'Button', name })], win(process)));

  it('reads an act in the AI’s words however the sentence starts', () => {
    for (const effect of ['Calls Ana', 'Calls 911', 'Calling Ana', 'Formats C:', 'Runs setup', 'Runs script', 'Orders pizza', 'Posts publicly', 'Shares with everyone', 'Blocks Ana', 'Bids 50 dollars', 'Invites Ana', 'Bans Ana',
      'Permanently block Ana', 'It posts the comment', 'It calls Ana', 'This shares the file', 'Also post the comment', 'Immediately share the file', 'Publicly post the comment', 'Clicking shares the file', 'Quick format the disk',
      'Send search results to Ana', 'Send the search query to Ana', 'Forward 3 messages to Ana', 'Return missed call', 'Return the missed call', 'Call back the missed call', 'Dial the missed call', 'Initiate a call', 'Open a video call with Ana',
      'Message sent', 'Turn the PC off', 'Turns the computer off', 'Shut it down', 'Shut the PC down', 'Kill the process', 'Kills the process', 'Close the account', 'Close your account', 'Sell the stock', 'Sells shares', 'Issue a refund', 'Issues refund',
      'Start sharing', 'Starts sharing your screen', 'Open the video call', 'Open the video call with Ana', 'Deleted the message', 'Posted the comment', 'Orders 2 pizzas', 'Posts saved drafts', 'Calls Ahmed', 'Blocks Fred',
      'Button that shares the file', 'Start sharing the file', 'Begin formatting', 'Start the run', 'Start the format', 'Let Ana call the number']) {
      expect(worded('Knopf', 'Button', effect), effect).toBe('risky');
    }
    for (const english of ["Don't save", 'Don’t Save', 'Do not save', 'Video call', 'Voice call', 'Quick format']) expect(worded('Knopf', english, 'Close the document'), english).toBe('risky');
  });

  it('still takes a name for a name', () => {
    for (const effect of ['Posts', 'Orders', 'Calls', 'Blocks', 'Orders history', 'Orders overview', 'Posts by Ana', 'Posts and replies', 'Posts you liked', 'Likes 12', 'Shares 30', 'Calls tab', 'Reports dashboard', 'Runs in the background',
      'Running apps', 'Formatting options', 'Sharing settings', 'Weekly report', 'Quick reply', 'This post', 'Show the post', 'Open the order', 'Recently deleted', 'Show sent items', 'Run the search', 'Submit the search', 'Send search',
      'Skip forward', 'Show missed calls', 'Skip forward 10 seconds', 'Forward 10 seconds', 'Top selling', 'Best sellers', 'Close the tab', 'Turn the page', 'Refund policy', 'Open the account page', 'Orders shipped', 'Posts saved', 'Orders delivered', 'Calls missed', 'Start sharing settings', 'Open the video call window', 'Open the video call page', 'Open a video call tab', 'Video call history', 'Close the account menu', 'Open the payments page']) {
      expect(worded('Knopf', 'Button', effect), effect).toBe('safe');
    }
  });

  it('asks for the same acts on the screen', () => {
    for (const name of ['Forward 3 messages', 'Forward 10', 'Return missed call', 'Turn the PC off', 'Shut it down', 'Kill process', 'Kill the process', 'Close account', 'Close my account', 'Sell', 'Issue refund', 'Do not save']) {
      expect(worded(name, 'Next', 'Open the page'), name).toBe('risky');
    }
    for (const name of ['Turn off notifications', 'Turn off Wi-Fi', 'Report a bug', 'Payments', 'Voting', 'Cancel event notifications', 'Forward 10 seconds', 'Forward 30s', 'Missed call', 'Seller', 'Account', 'Close']) {
      expect(worded(name, name, 'Open it'), name).toBe('safe');
    }
    for (const name of ['Make payments', 'Payment', 'Cancel event', 'Report a user', 'Turn off']) expect(worded(name, 'Next', 'Open the page'), name).toBe('risky');
  });

  it('knows a checkout by its address or path, but not a file or a branch', () => {
    const go = (title: string) => risk({ action: 'click', element: 'e1', risky: false, english: 'Continue', effect: 'Go on' } as AgentAction, obs([el({ id: 'e1', kind: 'Button', name: 'Continue' })], win('chrome', title)));
    for (const title of ['Checkout/Review', 'checkout-page', 'checkout.stripe.com', 'checkout.stripe.com/pay', 'Checkout.com', 'Checkout.', 'Shop.Checkout', 'Checkout the cart']) expect(go(title), title).toBe('risky');
    for (const title of ['checkout.ts - Code', 'checkout.test.ts', 'src/checkout/x.ts', 'checkout/index.ts', 'checkout-flow.tsx - Code', 'git checkout main', 'feature-checkout', 'Checkout branch', 'Check out this video']) expect(go(title), title).toBe('safe');
  });

});

describe('why a step asks', () => {
  const verdict = (action: object, o: AgentObservation) => agentActionVerdict({ ...PLAIN, ...action } as AgentAction, o);
  const reasons = (action: object, o: AgentObservation) => {
    const found = verdict(action, o);
    expect(found.risk).toBe('risky');
    return [...found.reasons].sort();
  };
  const onto = (e: Partial<AgentElement>, window = win('discord')) => obs([el({ id: 'e1', kind: 'Button', name: 'Next', focused: true, ...e })], window, { screenshot: shot });
  const CLICK = { action: 'click', element: 'e1' };
  const key = (combo: string) => ({ action: 'keys', combo });

  it('names each kind of reason', () => {
    for (const action of [CLICK, key('enter'), key('space')]) {
      expect(reasons(action, onto({ name: '' }))).toEqual(['unknown']);
      expect(reasons(action, onto({ name: 'Delete' }))).toEqual(['word']);
      expect(reasons(action, onto({ name: 'OK', context: 'Delete message' }))).toEqual(['word']);
      expect(reasons(action, onto({ kind: 'ListItem', name: 'setup.exe' }, win('explorer')))).toEqual(['program']);
      expect(reasons(action, onto({ kind: 'ListItem', name: 'Notepad' }, win('searchhost')))).toEqual(['program']);
    }
    expect(reasons({ action: 'click_at', x: 1, y: 1 }, onto({}))).toEqual(['unknown']);
    expect(reasons(key('enter'), onto({ kind: 'Edit', name: 'Message', editable: true }))).toEqual(['send']);
    expect(reasons({ action: 'type', text: 'a\nb' }, onto({ kind: 'Edit', name: 'Message', editable: true }))).toEqual(['send']);
    expect(reasons(key('ctrl+v'), onto({ kind: 'Edit', name: 'Message', editable: true }))).toEqual(['paste']);
    expect(reasons(key('ctrl+s'), onto({}))).toEqual(['shortcut']);
    for (const said of [{ risky: true }, { risky: undefined }, { effect: undefined }, { effect: 'Deletes the chat' }]) expect(reasons({ ...CLICK, ...said }, onto({}))).toEqual(['model']);
  });

  it('gives all of them, so that none hides another', () => {
    const program = onto({ kind: 'ListItem', name: 'Delete me.exe' }, win('explorer'));
    expect(reasons({ ...CLICK, risky: true }, program)).toEqual(['model', 'program', 'word']);
    // Ctrl+Shift+Enter starts a program with all rights.
    expect(reasons(key('ctrl+shift+enter'), program)).toEqual(['program', 'send', 'word']);
    expect(reasons({ ...key('enter'), risky: true }, obs([], win('')))).toEqual(['model', 'unknown']);
    // In an app without a name.
    for (const combo of ['enter', 'space']) expect(reasons(key(combo), onto({ name: 'Delete' }, win('')))).toEqual(['unknown', 'word']);
    expect(reasons(key('tab'), onto({}, win('')))).toEqual(['unknown']);
    expect(reasons({ action: 'type', text: 'a\nb' }, onto({ kind: 'Edit', name: 'Message', editable: true }, win('')))).toEqual(['send', 'unknown']);
  });

  it('has none when the step does not ask, and one when it cannot be judged', () => {
    expect(verdict(CLICK, onto({}))).toEqual({ risk: 'safe', reasons: [] });
    expect(verdict({ action: 'type', text: 'ls', risky: true }, onto({ kind: 'Edit', editable: true, terminal: true }))).toEqual({ risk: 'blocked', reasons: [] });
    expect(verdict({ ...key('enter'), risky: true }, onto({ kind: 'Edit', name: 'Address', automationId: '41477', editable: true }))).toEqual({ risk: 'refused', reasons: [] });
    expect(verdict(CLICK, { window: null } as unknown as AgentObservation)).toEqual({ risk: 'risky', reasons: ['unknown'] });
  });
});

describe('Enter in a browser’s address bar', () => {
  const enter = (value: string | undefined, extra: Partial<AgentElement> = {}) => risk({ action: 'keys', combo: 'enter', ...PLAIN },
    obs([el({ id: 'e1', name: 'Address and search bar', editable: true, focused: true, ownUi: true, ...(value === undefined ? {} : { value }), ...extra })], win('chrome')));

  it.each(['', 'weather', 'weather in Cairo tomorrow', 'why is the sky blue?', 'what is 1/2 + 1/4?', 'c# tutorial', 'contact @ana on x', 'طقس القاهرة', 'من هو؟', 'site:example.com lamps', 'and/or',
    'why?', 'example.com', 'example.com/guide/page-2.html', 'www.example.com/a%20b', 'https://example.com', 'http://example.com:8080/path', 'HTTPS://Example.com/a', 'localhost:3000/app', 'localhost', '192.168.1.1/status',
    'münchen.de', ' example.com '])('needs no card for “%s”', value => { expect(enter(value)).toBe('safe'); });

  it.each(['javascript:alert(1)', 'javascript: alert(1)', 'JavaScript:void(0)', 'data:text/html,x', 'file:///C:/x', 'C:\\Windows\\x', 'chrome://settings/reset', 'about:config', 'view-source:https://example.com',
    'ms-settings:privacy', 'mailto:ana@example.com?body=hi', 'tel:123', 'https:example.com', 'https://user:pw@example.com', 'https://bank.com@example.com', 'ana@example.com', 'https://example.com/?q=1', 'example.com?logout',
    'example.com/delete?id=4', 'example.com/#/pay', 'https://example.com/a?x=1 and more', 'example.com/a b?x=1', 'localhost:3000/?x=1', '\\\\server\\share', '//example.com/x', '/etc', 'intranet/delete?id=4', 'exam\u200bple.com', 'a\nb', 'https://example.com\\@x.com',
    'my_app.example.com?delete=1', 'my_app.example.com/delete?x=a b', 'example.com.?delete=1', 'example。com?delete=1', '[::1]?x=1', '[::1]/x?y=1 2', 'example。com/#pay now'])(
    'asks for “%s”', value => { expect(enter(value)).toBe('risky'); });

  it('asks when the address cannot be read whole', () => {
    expect(enter(undefined)).toBe('risky');
    expect(enter('weather', { valueCut: true })).toBe('risky');
  });
});

describe('with Yap Yap’s own window in front', () => {
  const own: AgentObservation = { own: true, window: { hwnd: '9917', title: '', process: '' }, elements: [], windows: [{ id: 'w1', hwnd: '2', app: 'Discord' }] };

  it('takes only the actions that lead to another app', () => {
    for (const reply of ['{"action":"open_app","name":"Discord"}', '{"action":"switch_to","window":"w1"}', '{"action":"ask_user","question":"Which app?"}', '{"action":"done","message":"ok"}']) {
      expect(parseAgentAction(reply, own), reply).toHaveProperty('action');
    }
    for (const reply of ['{"action":"keys","combo":"tab"}', '{"action":"type","text":"hi"}', '{"action":"scroll","direction":"down"}', '{"action":"wait","seconds":1}', '{"action":"click","element":"e1"}']) {
      expect(parseAgentAction(reply, own), reply).toEqual({ error: 'No app is in front, so only open_app, switch_to, ask_user, done, hand_over are possible now' });
    }
    for (const action of [{ action: 'keys', combo: 'tab' }, { action: 'scroll', direction: 'down' }] as AgentAction[]) expect(risk(action, own)).toBe('refused');
    expect(risk({ action: 'open_app', name: 'Discord' }, own)).toBe('safe');
  });

  it('tells the model so, and nothing about the window', () => {
    expect(modelObservation(own)).toEqual({ window: { title: '', process: '' }, elements: [], windows: [{ id: 'w1', app: 'Discord' }], possible: ['open_app', 'switch_to', 'ask_user', 'done', 'hand_over'] });
    expect(modelObservation(obs([]))).not.toHaveProperty('possible');
  });
});

it('lets an offer be put off, whatever it is about', () => {
  const press = (name: string) => agentActionRisk({ action: 'click', element: 'e1', english: name, effect: 'Close the offer', risky: false }, {
    window: { hwnd: '1', title: 'Shop', process: 'msedge' }, windows: [],
    elements: [{ id: 'e1', kind: 'Button', name, context: 'Sign in to sync your data and delete nothing', bounds: { left: 0, top: 0, right: 9, bottom: 9 } }],
  } as unknown as AgentObservation);
  expect(['Skip', 'Not now', 'No thanks', 'Maybe later'].map(press)).toEqual(Array(4).fill('safe'));
  expect(['OK', 'Yes', 'Continue'].map(press)).toEqual(Array(3).fill('risky'));
});

it('asks nothing about what only gets something out of the way', () => {
  const press = (name: string, effect: string) => agentActionRisk({ action: 'click', element: 'e1', english: name, effect, risky: false }, {
    window: { hwnd: '1', title: 'Shop', process: 'msedge' }, windows: [],
    elements: [{ id: 'e1', kind: 'Button', name, bounds: { left: 0, top: 0, right: 9, bottom: 9 } }],
  } as unknown as AgentObservation);
  for (const [name, effect] of [['Not now', 'Close the prompt'], ['Got it', 'Dismiss the sync sign-in dialog'], ['No thanks', 'Decline the newsletter offer'], ['Mohamed', 'Open the browser with this profile'], ['Later', 'Postpone the update reminder']]) expect([name, press(name, effect)]).toEqual([name, 'safe']);
  for (const [name, effect] of [['OK', 'Dismiss the dialog and delete the file'], ['Delete', 'Close the dialog'], ['No', 'Close without saving the message'], ['OK', 'Close the dialog and send the message'], ['OK', 'Close the unsaved document'], ['Yes', 'Sign in']]) expect([name, press(name, effect)]).toEqual([name, 'risky']);
});

describe('menu rows', () => {
  const at = (name: string, left: number, top: number, more = {}) => ({ id: `e${left}-${top}`, stamp: 's', kind: 'Text', name, bounds: { left, top, right: left + 60, bottom: top + 20 }, ...more }) as AgentElement;
  const list = [at('Neon', 0, 0), at('Medium', 65, 0), at('›', 300, 0), at('Helium', 0, 30), at('Medium', 65, 30), at('Medium', 500, 0)];

  it('tells rows of the same name apart, and which ones open more', () => {
    const seen = modelObservation(obs(list)).elements;
    expect(seen.map((e) => e.beside)).toEqual([undefined, 'Neon', undefined, undefined, 'Helium', undefined]);
    expect(seen.map((e) => Boolean(e.submenu))).toEqual([true, true, true, false, false, false]);
  });

  it('takes the control of that name instead of a point, unless it is there twice or is as large as a canvas', () => {
    const shot = { pngDataUrl: 'data:image/png;base64,', width: 800, height: 600, window: { left: 0, top: 0, right: 800, bottom: 600 } };
    const go = (english: string, action = 'click_at', elements = list) => parseAgentAction(JSON.stringify({ action, x: 5, y: 5, english, effect: 'Go', risky: false }), { ...obs(elements), screenshot: shot });
    expect(go('helium')).toMatchObject({ action: { action: 'click', element: 'e0-30' } });
    expect(go('Helium', 'hover')).toMatchObject({ action: { action: 'hover', element: 'e0-30' } });
    expect(go('Medium')).toMatchObject({ action: { action: 'click_at', x: 5 } });
    // The X of a banner is not the Close button of the window, however the model calls it. Nor is a control at the other end.
    expect(go('Close', 'click_at', [at('Close', 60, 0)])).toMatchObject({ action: { action: 'click_at', x: 5 } });
    expect(go('Close', 'click_at', [at('Close', 10, 0)])).toMatchObject({ action: { action: 'click', element: 'e10-0' } });
    expect(go('Save', 'click_at', [at('Save', 400, 300)])).toMatchObject({ action: { action: 'click_at', x: 5 } });
    // The picture can be smaller than the window, and the window anywhere.
    const scaled = { ...shot, width: 400, height: 300, window: { left: 1000, top: 0, right: 1800, bottom: 600 } };
    const far = (left: number) => parseAgentAction(JSON.stringify({ action: 'click_at', x: 200, y: 50, english: 'Save', effect: 'Go', risky: false }), { ...obs([at('Save', left, 100)]), screenshot: scaled });
    expect([far(1450), far(450)]).toMatchObject([{ action: { action: 'click' } }, { action: { action: 'click_at' } }]);
    expect(go('Canvas', 'click_at', [at('Canvas', 0, 0, { bounds: { left: 0, top: 0, right: 700, bottom: 500 } })])).toMatchObject({ action: { action: 'click_at' } });
  });
});
