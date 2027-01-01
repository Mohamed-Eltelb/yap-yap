import { describe, expect, it } from 'vitest';
import { macReplaceProbe, parseMacTarget } from '../../electron/macContext';

const target = JSON.stringify([
  4242, '_NS:6', 'Notes', null, [140, 55], [1000, 660],
  'AXTextArea', 'Note Body Text View', null, [649, 107], [474, 592], [17, 39],
]);

type Field = Record<string, unknown>;

function runReplace(field: Field, original: string, rewrite: string, pid = 4242) {
  const element = {
    attributes: {
      byName: (name: string) => {
        const read = () => {
          if (!(name in field)) throw new Error('no attribute');
          return field[name];
        };
        const attr = {
          value: read as (() => unknown) & { (to?: unknown): unknown },
          settable: () => true,
        };
        Object.defineProperty(attr, 'value', {
          configurable: true,
          get: () => read,
          set: (to: unknown) => {
            field[name] = to;
            if (name === 'AXSelectedText' && typeof field.AXValue === 'string') {
              field.AXValue = String(field.AXValue).replace('this are a bad sentence', String(to));
            }
          },
        });
        return attr;
      },
    },
  };
  const windowAttrs: Field = { AXIdentifier: '_NS:6', AXTitle: 'Notes', AXPosition: [140, 55], AXSize: [1000, 660] };
  const window = {
    attributes: { byName: (name: string) => ({ value: () => windowAttrs[name] }) },
  };
  const process = {
    unixId: () => pid,
    attributes: {
      byName: (name: string) => ({
        value: () => {
          if (name === 'AXFocusedWindow') return window;
          if (name === 'AXFocusedUIElement') return element;
          throw new Error('no attribute');
        },
      }),
    },
    windows: [window],
  };
  (window as { uiElements?: () => unknown[] }).uiElements = () => [element];
  const Application = (name: string) => {
    if (name !== 'System Events') throw new Error(name);
    return {
      processes: Object.assign([process], { whose: () => [process] }),
    };
  };
  const output = new Function('Application', `${macReplaceProbe(target, original, rewrite)}\nreturn run();`)(Application) as string;
  return { output, field };
}

describe('Mac selection replace', () => {
  it('reads a stored field identity', () => {
    expect(parseMacTarget(target)).toMatchObject({ pid: 4242, fieldId: 'Note Body Text View', role: 'AXTextArea' });
    expect(parseMacTarget('nope')).toBeUndefined();
  });

  it('replaces the current selection in the identified field', () => {
    const field: Field = {
      AXRole: 'AXTextArea', AXIdentifier: 'Note Body Text View',
      AXValue: 'Yap Yap replace\nthis are a bad sentence',
      AXSelectedText: 'this are a bad sentence',
      AXPosition: [649, 107], AXSize: [474, 592], AXSelectedTextRange: [17, 39],
      AXWindow: undefined,
    };
    const result = runReplace(field, 'this are a bad sentence', 'This is a bad sentence.');
    expect(result.output).toBe('confirmed');
    expect(result.field.AXValue).toBe('Yap Yap replace\nThis is a bad sentence.');
  });

  it('replaces the original text when the HUD click cleared the selection', () => {
    const field: Field = {
      AXRole: 'AXTextArea', AXIdentifier: 'Note Body Text View',
      AXValue: 'Yap Yap replace\nthis are a bad sentence',
      AXSelectedText: '',
      AXPosition: [649, 107], AXSize: [474, 592], AXSelectedTextRange: [17, 0],
    };
    const result = runReplace(field, 'this are a bad sentence', 'This is a bad sentence.');
    expect(result.output).toBe('confirmed');
    expect(result.field.AXValue).toBe('Yap Yap replace\nThis is a bad sentence.');
  });

  it('refuses to rewrite a field that no longer holds the original text once', () => {
    const field: Field = {
      AXRole: 'AXTextArea', AXIdentifier: 'Note Body Text View',
      AXValue: 'this are a bad sentence / this are a bad sentence',
      AXSelectedText: '',
      AXPosition: [649, 107], AXSize: [474, 592], AXSelectedTextRange: [1, 0],
    };
    expect(runReplace(field, 'this are a bad sentence', 'This is a bad sentence.').output).toBe('not-sent');
  });
});
