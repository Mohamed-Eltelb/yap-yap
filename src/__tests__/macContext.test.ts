import { describe, expect, it } from 'vitest';
import { MAC_FIELD_LIMIT, macProbe, parseMacCaret, parseMacContext, parseMacField } from '../../electron/macContext';
import { SELECTION_LIMIT, browserDomain, nearbyText, parseSelection } from '../../electron/dictationContext';

type Attributes = Record<string, unknown>;

/** Runs the probe script against a fake System Events and fake browsers. */
function runProbe(command: 'context' | 'field' | 'selection' | 'caret', {
  app, address, field, pid = 4242, window, writable = true, launched = [] as string[], switches = {} as Attributes, writes = [] as string[], hiddenUntilSwitched,
}: {
  app?: string; address?: string; field?: Attributes; pid?: number; window?: Attributes; writable?: boolean; launched?: string[];
  /** The app's accessibility switches (AXManualAccessibility, AXEnhancedUserInterface). */
  switches?: Attributes;
  /** Every switch the probe sets, as "name=value". */
  writes?: string[];
  /** The focused element shows up only once this switch is on, and a few reads later. */
  hiddenUntilSwitched?: string;
}) {
  const withAttributes = (values: Attributes): { attributes: { byName: (name: string) => { value: () => unknown; settable: () => boolean } } } => {
    const kids = values.AXChildren ?? values.children;
    const wrapped: Attributes = {
      ...values,
      ...(Array.isArray(kids) ? { AXChildren: kids.map((child) => withAttributes(child as Attributes)) } : {}),
      ...(window && values === field ? { AXWindow: withAttributes(window) } : {}),
    };
    return {
      attributes: { byName: (name: string) => ({
        value: () => { if (!(name in wrapped)) throw new Error('no attribute'); return wrapped[name]; },
        settable: () => writable && name === 'AXSelectedText',
      }) },
    };
  };
  const element = field && withAttributes(field);
  let readsSinceSwitch = 0;
  const focused = () => {
    if (!hiddenUntilSwitched) return element;
    if (switches[hiddenUntilSwitched] !== true) return undefined;
    return ++readsSinceSwitch >= 3 ? element : undefined;
  };
  const attribute = (name: string) => ({
    get value() {
      return () => {
        if (name === 'AXFocusedUIElement') { const found = focused(); if (!found) throw new Error('none'); return found; }
        if (!(name in switches)) throw new Error('no attribute');
        return switches[name];
      };
    },
    set value(to: unknown) {
      // System Events refuses an attribute the app does not have.
      if (!(name in switches)) throw new Error('no attribute');
      writes.push(`${name}=${String(to)}`);
      switches[name] = to;
    },
  });
  const process = {
    name: () => { if (!app) throw new Error('no access'); return app; },
    unixId: () => pid,
    attributes: { byName: attribute },
  };
  const tab = { url: () => { if (address === undefined) throw new Error('no window'); return address; } };
  const Application = (name: string) => {
    if (name === 'System Events') return { processes: { whose: () => [process] } };
    launched.push(name);
    return { windows: [{ currentTab: tab, activeTab: tab }] };
  };
  const delay = () => undefined;
  return new Function('Application', 'delay', `${macProbe(command)}\nreturn run();`)(Application, delay) as string;
}

describe('Mac context probe', () => {
  it('reads the frontmost app and a known browser\'s address', () => {
    expect(parseMacContext(runProbe('context', { app: 'Safari', address: 'https://mail.google.com/mail/u/0' })))
      .toEqual({ application: 'Safari', address: 'https://mail.google.com/mail/u/0' });
    expect(parseMacContext(runProbe('context', { app: 'Google Chrome', address: 'https://docs.google.com/spreadsheets/d/1' })))
      .toEqual({ application: 'Google Chrome', address: 'https://docs.google.com/spreadsheets/d/1' });
    expect(browserDomain('https://docs.google.com/spreadsheets/d/1')).toBe('sheets.google.com');
  });

  it('never sends Apple events to apps that are not known browsers', () => {
    const launched: string[] = [];
    expect(parseMacContext(runProbe('context', { app: 'Slack', address: 'x', launched }))).toEqual({ application: 'Slack' });
    expect(parseMacContext(runProbe('context', { app: 'Firefox', address: 'x', launched }))).toEqual({ application: 'Firefox' });
    expect(launched).toEqual([]);
  });

  it('keeps the app name when a browser has no window or refuses access', () => {
    expect(parseMacContext(runProbe('context', { app: 'Arc' }))).toEqual({ application: 'Arc' });
  });

  it('returns nothing without Accessibility access', () => {
    expect(parseMacContext(runProbe('context', {}))).toBeUndefined();
    expect(parseMacField(runProbe('field', {}))).toBeUndefined();
  });

  it('caps a long address', () => {
    const output = runProbe('context', { app: 'Safari', address: `https://example.com/${'a'.repeat(5000)}` });
    expect(parseMacContext(output)?.address).toHaveLength(2048);
  });
});

describe('Mac focused field probe', () => {
  it('reads the focused field with an identity that stays the same between reads', () => {
    const field = { AXRole: 'AXTextArea', AXValue: 'hey sam see you soon', AXIdentifier: 'composer', AXPosition: [10, 20] };
    const first = parseMacField(runProbe('field', { app: 'Messages', field }));
    expect(first).toEqual({ field: '4242|AXTextArea|composer||10,20', text: 'hey sam see you soon' });
    expect(parseMacField(runProbe('field', { app: 'Messages', field: { ...field, AXValue: 'changed' } }))?.field).toBe(first?.field);
  });

  it('never reads a password field', () => {
    expect(runProbe('field', { app: 'Safari', field: { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField', AXValue: 'hunter2' } })).toBe('{}');
    expect(runProbe('field', { app: 'Safari', field: { AXRole: 'AXSecureTextField', AXValue: 'hunter2' } })).toBe('{}');
  });

  it('skips fields that are too long or have no text', () => {
    expect(parseMacField(runProbe('field', { app: 'Notes', field: { AXRole: 'AXTextArea', AXValue: 'a'.repeat(MAC_FIELD_LIMIT + 1) } }))).toBeUndefined();
    expect(parseMacField(runProbe('field', { app: 'Notes', field: { AXRole: 'AXButton' } }))).toBeUndefined();
  });

  it('ignores malformed output', () => {
    expect(parseMacField('not json')).toBeUndefined();
    expect(parseMacField('[]')).toBeUndefined();
    expect(parseMacContext('')).toBeUndefined();
    expect(parseMacContext('{"application": 5}')).toBeUndefined();
  });
});

describe('Mac caret probe', () => {
  it('reads the text on both sides of a TextEdit caret', () => {
    // System Events reports an empty TextEdit selection as [caret + 1, caret].
    const output = runProbe('caret', {
      app: 'TextEdit',
      field: { AXRole: 'AXTextArea', AXValue: 'Please send the weekly report to the design team before Friday.', AXSelectedText: '', AXSelectedTextRange: [64, 63] },
    });
    expect(parseMacCaret(output)).toEqual({
      textBefore: 'Please send the weekly report to the design team before Friday.',
      textAfter: '',
    });
  });

  it('reads a caret in the middle of the field', () => {
    const output = runProbe('caret', {
      app: 'TextEdit',
      field: { AXRole: 'AXTextArea', AXValue: 'Hello.x', AXSelectedText: '', AXSelectedTextRange: [7, 6] },
    });
    expect(parseMacCaret(output)).toEqual({ textBefore: 'Hello.', textAfter: 'x' });
  });

  it('treats a selection as the insertion point', () => {
    const output = runProbe('caret', {
      app: 'TextEdit',
      field: { AXRole: 'AXTextArea', AXValue: 'Hello.x', AXSelectedText: 'x', AXSelectedTextRange: [7, 7] },
    });
    expect(parseMacCaret(output)).toEqual({ textBefore: 'Hello.', textAfter: '' });
  });

  it('never reads a password field', () => {
    expect(runProbe('caret', { app: 'Safari', field: { AXRole: 'AXSecureTextField', AXValue: 'hunter2', AXSelectedTextRange: [1, 0] } })).toBe('{}');
  });
});

describe('text beside the caret', () => {
  const mark = String.fromCharCode(0xfffc);
  it('stops at the nearest embedded element, so page toolbars never count as writing', () => {
    // From Google Sheets in Firefox, where the whole page is one editable area.
    const before = `${mark}${mark} ${mark}10${mark} B8:F8${mark}Then, fill out the tabs. \n${mark}${mark}Add1000more rows at the bottom${mark}${mark}Setup${mark}Expenses${mark}Income${mark}Summary${mark}${mark}Then, fill out the 'expenses' and 'Income' tabs. `;
    const after = `\n${mark}Turn on screen reader support${mark}${mark}To enable screen reader support`;
    expect(nearbyText(before, 'before')).toBe("Then, fill out the 'expenses' and 'Income' tabs. ");
    expect(nearbyText(after, 'after')).toBe('\n');
  });

  it('keeps plain text whole, within its length limit', () => {
    expect(nearbyText('Hi Sam, thanks.', 'before')).toBe('Hi Sam, thanks.');
    expect(nearbyText('x'.repeat(300), 'before')).toHaveLength(240);
    expect(nearbyText('y'.repeat(300), 'after')).toHaveLength(120);
    expect(nearbyText(mark, 'after')).toBeUndefined();
  });
});

describe('Selected text probe', () => {
  const selection = (field: Record<string, unknown>) => parseSelection(JSON.parse(runProbe('selection', { app: 'Safari', field })));

  it('distinguishes identical selections in different processes, windows, fields, and ranges', () => {
    const field = { AXRole: 'AXTextArea', AXSelectedText: 'same', AXPosition: [20, 40], AXSize: [200, 40], AXSelectedTextRange: [7, 4] };
    const window = { AXTitle: 'Document', AXPosition: [10, 20], AXSize: [800, 600] };
    const read = (changes: Partial<Parameters<typeof runProbe>[1]> = {}) =>
      JSON.parse(runProbe('selection', { app: 'TextEdit', field, window, ...changes }));
    const original = read();
    expect(original).toMatchObject({ text: 'same', editable: true, macTarget: expect.any(String) });
    expect(read().macTarget).toBe(original.macTarget);
    for (const changes of [
      { pid: 4250 },
      { window: { ...window, AXTitle: 'Other document' } },
      { field: { ...field, AXPosition: [20, 80] } },
      { field: { ...field, AXSelectedTextRange: [22, 4] } },
    ]) {
      expect(read(changes).macTarget).not.toBe(original.macTarget);
    }
    expect(read({ field: { ...field, AXEnabled: false } })).toMatchObject({ editable: false });
    expect(read({ writable: false })).toEqual({ text: 'same', editable: false });
    expect(read({ window: undefined }).macTarget).toBeUndefined();
    expect(read({ field: { ...field, AXSelectedTextRange: undefined } }).macTarget).toBeUndefined();
  });

  it('reads a selection from a focused child when the focused web area has none', () => {
    const child = { AXRole: 'AXTextArea', AXFocused: true, AXSelectedText: 'brave', AXPosition: [28, 170], AXSize: [309, 58], AXSelectedTextRange: [7, 11] };
    const output = runProbe('selection', {
      app: 'Safari',
      field: { AXRole: 'AXWebArea', AXSelectedText: '', AXChildren: [child] },
      window: { AXTitle: 'page', AXPosition: [20, 30], AXSize: [1240, 699] },
    });
    expect(JSON.parse(output)).toMatchObject({ text: 'brave', editable: true });
  });

  it('ignores a leftover child selection when the page itself is focused', () => {
    const child = { AXRole: 'AXTextArea', AXFocused: false, AXSelectedText: 'This is a bad sentence.', AXPosition: [28, 170], AXSize: [309, 58], AXSelectedTextRange: [1, 23] };
    const output = runProbe('selection', {
      app: 'Safari',
      field: { AXRole: 'AXWebArea', AXSelectedText: '', AXChildren: [child] },
      window: { AXTitle: 'page', AXPosition: [20, 30], AXSize: [1240, 699] },
    });
    expect(JSON.parse(output)).toEqual({});
  });

  it('reads the selection in read-only and editable text', () => {
    expect(selection({ AXRole: 'AXWebArea', AXSelectedText: 'Quarterly sales rose.' }))
      .toEqual({ text: 'Quarterly sales rose.', truncated: false, editable: false });
    expect(selection({ AXRole: 'AXTextArea', AXSelectedText: ' keep spacing ' }))
      .toEqual({ text: ' keep spacing ', truncated: false, editable: true });
  });

  it('finds nothing without a selection or in a password field', () => {
    expect(selection({ AXRole: 'AXTextArea', AXSelectedText: '' })).toBeUndefined();
    expect(selection({ AXRole: 'AXTextArea' })).toBeUndefined();
    expect(selection({ AXRole: 'AXSecureTextField', AXSelectedText: 'hunter2' })).toBeUndefined();
    expect(JSON.parse(runProbe('selection', { app: 'Safari', field: { AXRole: 'AXSecureTextField', AXSelectedText: 'hunter2' } }))).toEqual({ password: true });
  });

  it('cuts a long selection and says so', () => {
    const long = selection({ AXRole: 'AXTextArea', AXSelectedText: 'a'.repeat(SELECTION_LIMIT + 500) });
    expect(long?.text).toHaveLength(SELECTION_LIMIT);
    expect(long?.truncated).toBe(true);
    expect(parseSelection({ text: 'a'.repeat(SELECTION_LIMIT) })?.truncated).toBe(false);
    // An emoji across the limit is left out whole, never cut in half.
    const fox = parseSelection({ text: 'x'.repeat(SELECTION_LIMIT - 1) + '🦊' });
    expect(fox?.text).toBe('x'.repeat(SELECTION_LIMIT - 1));
    expect(fox?.truncated).toBe(true);
    expect(parseSelection({ text: 'x'.repeat(SELECTION_LIMIT - 2) + '🦊' })?.text.endsWith('🦊')).toBe(true);
  });

  it('switches on accessibility in Electron apps and leaves it on', () => {
    const writes: string[] = [];
    const field = { AXRole: 'AXWebArea', AXSelectedText: 'from Slack' };
    const read = runProbe('selection', { app: 'Slack', field, writes, switches: { AXManualAccessibility: false }, hiddenUntilSwitched: 'AXManualAccessibility' });
    expect(parseSelection(JSON.parse(read))?.text).toBe('from Slack');
    expect(writes).toEqual(['AXManualAccessibility=true']);

    const again: string[] = [];
    runProbe('selection', { app: 'Slack', field, writes: again, switches: { AXManualAccessibility: true } });
    expect(again).toEqual([]);
  });

  it('switches on a Chromium browser\'s accessibility only for the read', () => {
    const writes: string[] = [];
    const read = runProbe('selection', {
      app: 'Google Chrome', field: { AXRole: 'AXTextArea', AXSelectedText: 'from Chrome' }, writes,
      switches: { AXEnhancedUserInterface: false }, hiddenUntilSwitched: 'AXEnhancedUserInterface',
    });
    expect(parseSelection(JSON.parse(read))).toEqual({ text: 'from Chrome', truncated: false, editable: true });
    expect(writes).toEqual(['AXEnhancedUserInterface=true', 'AXEnhancedUserInterface=false']);
  });

  it('reads native apps that have no switch', () => {
    const writes: string[] = [];
    expect(JSON.parse(runProbe('selection', { app: 'TextEdit', field: { AXRole: 'AXTextArea', AXSelectedText: 'plain' }, writes })))
      .toEqual({ text: 'plain', editable: true });
    expect(writes).toEqual([]);
  });

  it('treats whitespace and malformed output as no selection', () => {
    expect(parseSelection({ text: ' \n\t' })).toBeUndefined();
    expect(parseSelection(undefined)).toBeUndefined();
    expect(parseSelection({ text: 5 })).toBeUndefined();
  });
});
