// @vitest-environment node
// Which typing gives a file a new name, and which of several files that is.
import { describe, expect, it } from 'vitest';
import { agentActionRisk, renamedFile, type AgentAction, type AgentElement, type AgentObservation } from '../../electron/desktopAssistantAgentActions';
import { similarFiles } from '../../electron/desktopAssistantAgentAsked';

const file = (name: string, i: number): AgentElement[] => [
  { id: `r${i}`, stamp: 's', kind: 'ListItem', name, bounds: { left: 0, top: i * 20, right: 400, bottom: i * 20 + 20 } },
  { id: `c${i}`, stamp: 's', kind: 'Edit', name: 'Name', value: name, automationId: 'System.ItemNameDisplay', editable: true, bounds: { left: 2, top: i * 20 + 2, right: 100, bottom: i * 20 + 18 } },
];
const seen = (window: Partial<AgentObservation['window']> = {}, extra: AgentElement[] = []) => ({
  window: { hwnd: '1', title: 'Files', process: 'explorer', ...window }, windows: [],
  elements: [...['Hard 2.txt', 'Hard.txt', 'List.txt'].flatMap(file), ...extra],
}) as AgentObservation;
const type = (element: string | undefined, replace = true): AgentAction => ({ action: 'type', text: 'Notes', ...(element ? { element } : {}), ...(replace ? { replace } : {}) });
const head: AgentElement = { id: 'h', stamp: 's', kind: 'SplitButton', name: 'Name', automationId: 'System.ItemNameDisplay', bounds: { left: 0, top: 0, right: 90, bottom: 9 } };

describe('typing on a file', () => {
  it('renames it, by its name or its row', () => {
    for (const id of ['c1', 'r1']) {
      expect(renamedFile(type(id), seen())?.id).toBe(id);
      expect(agentActionRisk(type(id), seen())).toBe('safe');
    }
  });
  it('only looks for a file when nothing is replaced', () => {
    const o = seen();
    o.elements[0].focused = true;
    expect(renamedFile(type(undefined, false), o)).toBeUndefined();
  });
  it('renames nothing outside a list of files', () => {
    expect(renamedFile(type('h'), seen({}, [head]))).toBeUndefined();
    expect(renamedFile(type('r1'), seen({ process: 'notepad' }))).toBeUndefined();
    expect(renamedFile(type('r1'), seen({ className: 'MultitaskingViewFrame' }))).toBeUndefined();
    expect(renamedFile(type('r1'), seen({ dialog: true }))).toBeUndefined();
  });
});

describe('several files that the words can mean', () => {
  const names = (action: AgentAction, said: string) => similarFiles(action, seen(), [said]).map((e) => e.name);
  it('are found before one is renamed or its name is clicked', () => {
    for (const action of [type('c1'), type('r1'), { action: 'click', element: 'c1' } as AgentAction]) expect(names(action, 'Rename the hard file to Notes')).toEqual(['Hard 2.txt', 'Hard.txt']);
  });
  it('are none when only one fits', () => {
    expect(names(type('c2'), 'Rename the list file to Notes')).toEqual([]);
    expect(names(type('c1'), 'Rename Hard.txt to Notes')).toEqual([]);
  });
});
