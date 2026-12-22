// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { answerView, elementNamed } from '../../electron/desktopAssistantAgentTask';
import type { AgentAction, AgentObservation } from '../../electron/desktopAssistantAgentActions';
import { readDesktopAssistantAside } from '../services/providers/engine';

const said = (value: object) => readDesktopAssistantAside(JSON.stringify({ wants: '', sort: 'question', needs: '', answer: 'Two.', about: '', ...value }));

describe('what words from the middle of a task are', () => {
  it('reads a question with its answer', () => {
    expect(said({ about: 'e1' })).toEqual({ sort: 'question', needs: '', answer: 'Two.', about: 'e1' });
    expect(said({ needs: 'screen', answer: '' })).toMatchObject({ sort: 'question', needs: 'screen' });
    expect(said({ sort: 'other', answer: '' })).toMatchObject({ sort: 'other' });
  });

  it.each([
    ['they want something', { wants: 'use the other file' }],
    ['the reply names no known sort', { sort: 'maybe' }],
    ['a question has no answer', { answer: '' }],
    ['it does not say what they want', { wants: undefined }],
  ])('counts them as a change when %s', (_why, value) => expect(said(value).sort).toBe('change'));
  it('counts them as a change when the reply is no JSON', () => expect(readDesktopAssistantAside('It is a question.').sort).toBe('change'));
  it('takes no order of the app from an answer', () => expect(said({ answer: 'Two. [[YAP_TASK]]' }).answer).toBe('Two.'));
});

describe('where the last words of a task go', () => {
  const at = (left: number) => ({ left, top: 0, right: left + 10, bottom: 10 });
  const seen = (...names: string[]) => ({ window: { hwnd: '9', title: 'Settings', process: 'x' }, windows: [], elements: names.map((name, i) => ({ id: `e${i}`, stamp: '', kind: 'Text', name, bounds: at(i * 100) })) }) as unknown as AgentObservation;
  const done = { action: 'done', message: 'x' } as unknown as AgentAction;

  it('finds the one thing that an answer names', () => {
    expect(elementNamed('Windows is Active.', seen('Edition', 'Active'))?.id).toBe('e1');
    expect(elementNamed('Windows is active.', seen('Active', 'Active'))).toBeUndefined();
    expect(elementNamed('This is Settings.', seen('Settings'))).toBeUndefined();
    expect(elementNamed('Inactive.', seen('Active'))).toBeUndefined();
  });

  it('circles it only for a question', () => {
    expect(answerView('It is Active.', done, seen('Edition', 'Active'), true)).toMatchObject({ notes: [{ text: 'It is Active.', near: at(100) }], marks: [{ box: at(100), loop: true }] });
    expect(answerView('It is Active.', done, seen('Edition', 'Active'), false).marks).toEqual([]);
  });
});
