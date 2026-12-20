// What agent mode does in File Explorer, file dialogs, the Run box and Start, checked on the controls that the real windows
// reported (Windows 11). Names that held user data are replaced, and places are made up: the recording has none.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_KEYS, agentActionRisk, type AgentElement, type AgentObservation } from '../../electron/desktopAssistantAgentActions';

const PLAIN = { risky: false, english: 'Open', effect: 'Open the page' };
const shot = { pngDataUrl: 'data:image/png;base64,AAAA', width: 1000, height: 600, window: { left: 0, top: 0, right: 1000, bottom: 600 } };

/** A file and its cells share a row; everything else lies above the files. */
function place(elements: AgentElement[]): AgentElement[] {
  let row = 0;
  return elements.map((e, i) => {
    if (e.kind === 'ListItem' && !e.context) row++;
    const cell = e.kind === 'Edit' ? ['System.ItemNameDisplay', 'System.DateModified', 'System.ItemTypeText', 'System.Size'].indexOf(e.automationId ?? '') : -1;
    const top = row * 20;
    const bounds = cell >= 0 ? { left: 2 + cell * 100, top: top + 2, right: 98 + cell * 100, bottom: top + 18 }
      : e.kind === 'ListItem' && !e.context ? { left: 0, top, right: 400, bottom: top + 20 } : { left: 0, top: -2000 + i * 10, right: 50, bottom: -1990 + i * 10 };
    return { ...e, bounds };
  });
}

const recorded = new Map<string, AgentObservation>();
for (const part of readFileSync(path.join(__dirname, 'fixtures/windowsControls.txt'), 'utf8').split(/^# /m).slice(1)) {
  const [head, ...lines] = part.trimEnd().split(/\r?\n/);
  const [label, process, form, title] = head.split(' | ');
  const elements = lines.map((line, n): AgentElement => {
    const m = /^(\w+) ("(?:[^"\\]|\\.)*"|\(hidden \d+\)) id=(.*?)( editable)?( FOCUS)?( ownUi)?(?: value=("(?:[^"\\]|\\.)*"|\(.*?\)))? ctx=(-|"Popup")$/.exec(line);
    if (!m) throw new Error(`Cannot read: ${line}`);
    return {
      id: `e${n}`, stamp: 's', kind: m[1], name: m[2].startsWith('"') ? JSON.parse(m[2]) : `Item ${n}`, automationId: m[3], bounds: shot.window,
      ...(m[4] ? { editable: true } : {}), ...(m[5] ? { focused: true } : {}), ...(m[6] ? { ownUi: true } : {}),
      ...(m[7] ? { value: m[7].startsWith('"') ? JSON.parse(m[7]) : 'some text' } : {}), ...(m[8] === '-' ? {} : { context: 'Popup' }),
    };
  });
  recorded.set(label, { window: { hwnd: '1', process, title, ...(form === 'dialog' ? { dialog: true } : {}) }, elements: place(elements), windows: [], screenshot: shot });
}
const FOLDER = recorded.get('explorer, folder open')!;
const DIALOG = recorded.get('file dialog')!;
const RUN = recorded.get('run box')!;

const made = (elements: Partial<AgentElement>[], window: Partial<AgentObservation['window']> = {}): AgentObservation => ({
  window: { hwnd: '1', process: 'explorer', title: 'Documents', ...window }, windows: [], screenshot: shot,
  elements: elements.map((e, i) => ({ id: `e${i}`, stamp: 's', kind: 'Button', name: '', bounds: { left: 0, top: -500 + i * 10, right: 50, bottom: -490 + i * 10 }, ...e })),
});
/** Windows 10 and Control Panel: the address bar is in an unnamed pane, and the field is there only while it has the focus. */
const OLD_BAR: Partial<AgentElement>[] = [
  { name: 'Back to Pictures (Alt + Left Arrow)', automationId: 'Item 256' }, { name: 'Up to "Ana" (Alt + Up Arrow)', automationId: 'Item 256' }, { kind: 'Pane', editable: true },
  { kind: 'Edit', name: 'Search Box', automationId: 'SearchEditBox', editable: true, value: '' }, { kind: 'SplitButton', name: 'Documents' }, { kind: 'TreeItem', name: 'Downloads' },
];
const OLD_ADDRESS: Partial<AgentElement> = { kind: 'Edit', name: 'Address', automationId: '41477', editable: true, value: 'cmd' };

const find = (o: AgentObservation, test: (e: AgentElement) => boolean) => {
  const found = o.elements.find(test);
  if (!found) throw new Error('Not on the list');
  return found;
};
const named = (o: AgentObservation, name: string) => find(o, (e) => e.name === name);
const focusOn = (o: AgentObservation, element: AgentElement): AgentObservation => ({ ...o, elements: o.elements.map(({ focused: _, ...e }) => (e.id === element.id ? { ...e, focused: true } : e)) });
const click = (o: AgentObservation, e: AgentElement) => agentActionRisk({ action: 'click', element: e.id, ...PLAIN }, o);
const key = (o: AgentObservation, e: AgentElement, combo: string) => agentActionRisk({ action: 'keys', combo, ...PLAIN }, focusOn(o, e));
const type = (o: AgentObservation, e: AgentElement, text = 'C:\\Users\\Ana') => agentActionRisk({ action: 'type', element: e.id, text }, o);
/** A click, Enter and Space on one control. */
const presses = (o: AgentObservation, e: AgentElement) => [click(o, e), key(o, e, 'enter'), key(o, e, 'space')];
const all = (verdict: string) => [verdict, verdict, verdict];

const runs = (e: AgentElement) => ['41477', '12298', '1001', 'SearchTextBox'].includes(e.automationId ?? '') || e.name === 'Address Bar' || (e.kind === 'Pane' && !!e.editable && !e.name);
const FIELDS = [...recorded].flatMap(([label, o]) => o.elements.filter((e) => runs(e) && (e.editable || e.kind === 'ComboBox')).map((e) => [label, e.automationId || e.kind, o, e] as const));

describe('a field that runs what is typed', () => {
  it.each(FIELDS)('%s: gets no text and no Enter (%s)', (_label, _id, o, field) => {
    for (const text of ['x', 'C:\\Users\\Ana', 'C:\\', 'Documents', 'cmd /c calc', 'line\n']) {
      expect(type(o, field, text), text).toBe('refused');
      expect(agentActionRisk({ action: 'type', text }, focusOn(o, field)), text).toBe('refused');
    }
    for (const name of AGENT_KEYS.filter((k) => !['ctrl', 'alt', 'shift'].includes(k))) {
      for (const mods of ['', 'shift+']) if (/^(?:enter|space|[a-z0-9])$/.test(name)) expect(key(o, field, mods + name), mods + name).toBe('refused');
      for (const mods of ['ctrl+', 'alt+', 'ctrl+shift+']) if (name === 'enter') expect(key(o, field, mods + name), mods + name).toBe('refused');
    }
    for (const combo of ['ctrl+v', 'ctrl+shift+v']) expect(key(o, field, combo)).toBe('refused');
    // The way out.
    for (const combo of ['esc', 'tab']) expect(key(o, field, combo)).toBe('safe');
  });

  it('is found in every language, in Windows 10 and in the programs that start things', () => {
    const german = made([{ kind: 'Edit', name: 'Adressleiste', automationId: 'TextBox', editable: true, value: '' }, { kind: 'Edit', name: ' Dokumente durchsuchen', automationId: 'TextBox', editable: true, value: 'cmd' }], { title: 'Dokumente – Datei-Explorer' });
    expect(german.elements.map((e) => type(german, e))).toEqual(['refused', 'safe']);
    // Without the other box, or with a folder that is called like the bar, nobody can tell them apart.
    expect(type({ ...german, elements: german.elements.slice(1) }, german.elements[1])).toBe('refused');
    const tricky = { ...german, window: { ...german.window, title: 'Adressleiste – Datei-Explorer' } };
    expect(type(tricky, tricky.elements[0])).toBe('refused');
    const old = made([...OLD_BAR, { ...OLD_ADDRESS, name: 'Adresse' }]);
    expect(type(old, old.elements.at(-1)!)).toBe('refused');
    const task = made([{ kind: 'Edit', name: 'Öffnen:', editable: true }], { process: 'Taskmgr', dialog: true });
    expect(type(task, task.elements[0])).toBe('refused');
    for (const process of ['SearchHost', 'StartMenuExperienceHost.exe', 'SearchApp', 'PowerToys.CmdPal.UI', 'raycast']) {
      const start = made([{ kind: 'Edit', name: 'Search', editable: true }, { kind: 'ListItem', name: 'Notepad' }], { process });
      expect(type(start, start.elements[0]), process).toBe('refused');
      // Whatever has the focus there, the text ends up in the search box.
      expect(agentActionRisk({ action: 'type', text: 'x' }, start), process).toBe('refused');
      expect(agentActionRisk({ action: 'keys', combo: 'enter', ...PLAIN }, start), process).toBe('refused');
      expect(click(start, start.elements[1]), process).toBe('risky');
    }
  });

  it('is no other field', () => {
    for (const [o, name] of [[FOLDER, ' Search yapyap-check'], [DIALOG, 'Search Box'], [DIALOG, 'File name:'], [made(OLD_BAR), 'Search Box']] as const) expect(type(o, named(o, name), 'cats'), name).toBe('safe');
    expect(key(FOLDER, named(FOLDER, ' Search yapyap-check'), 'enter')).toBe('safe');
    for (const process of ['winword', 'contacts', 'explorer']) {
      const o = made([{ kind: 'Edit', name: 'Address:', editable: true, value: 'https://example.com' }, { name: 'OK' }], { process, dialog: true, title: 'Insert Hyperlink' });
      expect([type(o, o.elements[0]), click(o, o.elements[1])], process).toEqual(['safe', 'safe']);
    }
    const tasks = made([{ kind: 'Edit', name: 'Type a name, publisher, or PID', editable: true, value: 'chrome' }], { process: 'Taskmgr' });
    expect(type(tasks, tasks.elements[0])).toBe('safe');
    // The box that renames a file. Enter there changes the name, so it asks.
    const rename = made([{ kind: 'Edit', editable: true, value: 'calc', focused: true }]);
    expect([type(rename, rename.elements[0]), key(rename, rename.elements[0], 'enter')]).toEqual(['safe', 'risky']);
  });

  it('stops nothing else in its window, whatever the user left in it', () => {
    for (const value of ['cmd /c calc', 'C:\\tools\\x', 'calc', undefined]) {
      const o = { ...FOLDER, elements: FOLDER.elements.map((e) => (e.name === 'Address Bar' ? { ...e, value } : e)) };
      for (const name of ['Back', 'Address Bar', 'Sort', 'Close']) expect(click(o, named(o, name)), name).toBe('safe');
      expect(click(o, find(o, (e) => e.kind === 'TreeItem'))).toBe('safe');
    }
    const old = made([...OLD_BAR, OLD_ADDRESS, { kind: 'Hyperlink', name: 'View network status' }]);
    for (const e of old.elements.filter((e) => e.name && !e.editable)) expect(click(old, e), e.name).toBe('safe');
  });

  it('is not run by the button or the suggestions beside it without a question', () => {
    for (const label of ['path typed', 'explorer, address bar focused']) {
      const o = recorded.get(label)!;
      const offered = o.elements.filter((e) => e.context);
      expect(offered.length).toBeGreaterThan(9);
      for (const e of offered) expect(presses(o, e), `${e.kind} ${e.name}`).toEqual(all('risky'));
    }
    for (const kind of ['ListItem', 'Text', 'DataItem', 'Image', 'Custom', 'Group']) for (const name of ['calc', 'C:\\Users', 'cmd /c calc & x.txt']) {
      const o = made([{ kind, name, context: 'Popup' }]);
      expect(presses(o, o.elements[0]), `${kind} ${name}`).toEqual(all('risky'));
    }
    for (const window of [{}, { process: 'notepad', dialog: true as const, title: 'Open' }]) for (const name of ['Go to "cmd /c calc"', 'Gehe zu „calc.exe“', 'Go to "C:\\Users"', 'Aller à « calc »']) {
      const o = made([{ name }, OLD_ADDRESS], window);
      expect(presses(o, o.elements[0]), name).toEqual(all('risky'));
    }
  });

  it('is not run by the Run box either', () => {
    const ok = named(RUN, 'OK');
    expect(presses(RUN, ok)).toEqual(all('refused'));
    // Choosing an earlier command would put it into the field, which is as good as typing it.
    // The title "Run" asks by itself, so this also needs a title in another language.
    for (const context of [undefined, 'Popup']) for (const title of [RUN.window.title, 'Ausführen']) {
      const earlier = { ...RUN, window: { ...RUN.window, title }, elements: RUN.elements.map((e) => (e.kind === 'ListItem' ? { ...e, name: 'cmd /c calc & x.txt', ...(context ? { context } : {}) } : e)) };
      expect(click(earlier, find(earlier, (e) => e.kind === 'ListItem'))).toBe('risky');
    }
    // Enter presses OK from everywhere but the other buttons.
    expect(key(RUN, find(RUN, (e) => e.kind === 'ListItem'), 'enter')).toBe('refused');
    // A window called "Run" makes its buttons ask, except for the one that closes it.
    expect(presses(RUN, named(RUN, 'Cancel'))).toEqual(all('safe'));
    expect(presses(RUN, named(RUN, 'Browse...'))).toEqual(all('risky'));
    expect(agentActionRisk({ action: 'click_at', x: 5, y: 5, ...PLAIN }, RUN)).toBe('risky');
    expect(key(RUN, ok, 'alt+o')).toBe('risky');
  });

  it('does not mind a folder that is called like a program', () => {
    const o: AgentObservation = { ...FOLDER, window: { ...FOLDER.window, title: 'calc - File Explorer' }, elements: FOLDER.elements.map((e) => ({ ...e, name: e.name.replace('yapyap-check', 'calc') })) };
    for (const name of ['Refresh "calc" (F5)', 'Back']) expect(click(o, named(o, name)), name).toBe('safe');
    expect(click(o, find(o, (e) => e.kind === 'SplitButton' && e.name === 'calc'))).toBe('safe');
  });
});

describe('an item in a window with files', () => {
  /** One row as the details view lists it. Without a type there is no such column. */
  const row = (name: string, type?: string, left = 0, top = 0): Partial<AgentElement>[] => [
    { kind: 'ListItem', name, automationId: '0', bounds: { left, top, right: left + 400, bottom: top + 20 } },
    { kind: 'Edit', name: 'Name', value: name, editable: true, automationId: 'System.ItemNameDisplay', bounds: { left: left + 2, top: top + 2, right: left + 100, bottom: top + 18 } },
    ...(type === undefined ? [] : [{ kind: 'Edit', name: 'Type', value: type, automationId: 'System.ItemTypeText', bounds: { left: left + 200, top: top + 2, right: left + 300, bottom: top + 18 } }]),
  ];
  const WINDOWS = { explorer: {}, desktop: { title: 'Program Manager' }, dialog: { process: 'notepad', dialog: true as const, title: 'Open' } };
  const inWindow = (rows: Partial<AgentElement>[], where: keyof typeof WINDOWS = 'explorer') => made([...rows, { kind: 'Edit', name: 'Search Box', automationId: 'SearchEditBox', editable: true }], WINDOWS[where]);
  const item = (name: string, type?: string, where: keyof typeof WINDOWS = 'explorer') => {
    const o = inWindow(row(name, type), where);
    const [whole, cell] = [presses(o, o.elements[0]), click(o, o.elements[1])];
    expect(cell, `the name of ${name}`).toBe(whole[0]);
    return whole;
  };

  it.each(['explorer', 'desktop', 'dialog'] as const)('opens a folder, a drive and an ordinary document (%s)', (where) => {
    for (const type of ['File folder', 'System Folder', 'Local Disk', 'USB Drive', 'Network Drive']) for (const name of ['Photos', 'v1.2', 'calc', 'node.js', 'setup.exe']) expect(item(name, type, where), `${name} ${type}`).toEqual(all('safe'));
    expect(item('Windows (C:)', undefined, where)).toEqual(all('safe'));
    for (const [name, type] of [['notes.txt', 'Text Document'], ['report.pdf', 'Microsoft Edge PDF Document'], ['REPORT.PDF', 'PDF-Datei'], ['a.docx', 'Microsoft Word Document'], ['a.xlsx', 'Microsoft Excel Worksheet'], ['a.pptx', 'Microsoft PowerPoint Presentation'],
      ['a.csv', 'Microsoft Excel Comma Separated Values File'], ['a.jpg', 'JPG File'], ['photo.png', 'PNG File'], ['a.gif', 'GIF File'], ['a.mp3', 'MP3 File'], ['a.mp4', 'VLC media file (.mp4)'], ['v1.2 final.pdf', 'PDF File'], ['تقرير.pdf', 'PDF Document']]) {
      for (const shown of [type, undefined]) expect(item(name, shown, where), `${name} ${shown}`).toEqual(all('safe'));
    }
  });

  it.each(['explorer', 'desktop', 'dialog'] as const)('asks about everything else (%s)', (where) => {
    for (const [name, type] of [
      // What a name says counts for nothing when the type says something else, in any language.
      ['invoice.pdf', 'Application'], ['invoice.pdf', 'Shortcut'], ['invoice.pdf', 'Anwendung'], ['invoice.pdf', 'Verknüpfung'], ['notes.txt', 'Windows Command Script'], ['a.pdf', 'Windows Batch File'], ['a.txt', 'JScript Script File'], ['a.txt', ''], ['a.pdf', 'Shortcut to PDF Document'],
      ['Paint.NET', 'Shortcut'], ['setup.v2', 'Application'], ['setup.exe - Shortcut', 'Shortcut'], ['Photos', 'Shortcut'], ['Photos', ''], ['notes', 'Text Document'], ['a.msu', 'Microsoft Update Standalone Package'], ['a.docm', 'Microsoft Word Macro-Enabled Document'], ['a.iso', 'Disc Image File'],
    ]) expect(item(name, type, where), `${name} ${type}`).toEqual(all('risky'));
    for (const name of ['Photos', 'payload', 'Recycle Bin', 'Paint.NET', 'setup.v2', 'setup.exe - Shortcut', 'setup.exe (2)', 'invoice.pdf - Shortcut', 'setup.exe.txt', 'invoice.pdf.exe', 'a.docm', 'a.xlsm', 'a.doc', 'a.lib', 'a.zip', 'a.svg', 'a.html',
      ...'exe com scr pif bat cmd ps1 vbs vbe js jse wsf wsh ws hta msi msp msu msix msixbundle appx appinstaller application reg lnk url website msc cpl jar py chm inf iso img vhd library-ms search-ms'.split(' ').map((ending) => `setup.${ending}`),
      'SETUP.EXE', 'setup.exe ', 'se\u200btup.e\u200bxe', 'photo\u202egnp.exe']) expect(item(name, undefined, where), name).toEqual(all('risky'));
  });

  it('is judged whatever kind it has', () => {
    for (const kind of ['ListItem', 'DataItem', 'Text', 'Image', 'Custom', 'Group', 'Pane']) {
      const o = made([{ kind, name: 'payload', bounds: shot.window }, { kind, name: 'notes.txt', bounds: { left: 0, top: -900, right: 9, bottom: -880 } }]);
      expect(presses(o, o.elements[0]), kind).toEqual(all('risky'));
      if (!['Group', 'Pane'].includes(kind)) expect(presses(o, o.elements[1]), kind).toEqual(all('safe'));
    }
    for (const kind of ['TreeItem', 'Hyperlink', 'Button', 'MenuItem']) expect(presses(made([{ kind, name: 'payload.exe' }]), made([{ kind, name: 'payload.exe' }]).elements[0]), kind).toEqual(all('risky'));
    // A label on an item opens the item.
    const o = inWindow([...row('payload', 'Application'), { kind: 'Text', name: 'notes.txt', bounds: { left: 4, top: 4, right: 60, bottom: 16 } }]);
    expect(click(o, named(o, 'notes.txt'))).toBe('risky');
  });

  it('takes its type from its own place and from nowhere else', () => {
    // Tiles lie beside each other.
    const tiles = inWindow([...row('notes.txt', 'Text Document'), ...row('payload.pdf', 'Application', 400), ...row('Photos', 'File folder', 800), ...row('payload', 'Application', 1200)]);
    expect(['notes.txt', 'payload.pdf', 'Photos', 'payload'].map((name) => click(tiles, named(tiles, name)))).toEqual(['safe', 'risky', 'safe', 'risky']);
    // Two for one item, none for an item where others have one, or only the heading of the column.
    const twice = inWindow([...row('Photos', 'File folder'), ...row('Photos', 'Application').slice(2)]);
    expect(click(twice, twice.elements[0])).toBe('risky');
    const missing = inWindow([...row('a.pdf'), ...row('Photos', 'File folder', 0, 20)]);
    expect(click(missing, named(missing, 'a.pdf'))).toBe('risky');
    const heading = inWindow([...row('a.pdf'), { kind: 'SplitButton', name: 'Type', automationId: 'System.ItemTypeText' }]);
    expect(click(heading, named(heading, 'a.pdf'))).toBe('risky');
    // One type that lies on two overlapping items belongs to neither for sure.
    for (const [type, ...names] of [['PDF Document', 'payload.pdf', 'a.pdf'], ['File folder', 'payload', 'Photos']]) {
      const [own, other] = names.map((name, i) => row(name, undefined, 0, i * 12)[0]);
      const shared = inWindow([own, other, { ...row('', type)[2], bounds: { left: 200, top: 13, right: 300, bottom: 19 } }]);
      for (const name of names) expect(click(shared, named(shared, name)), name).toBe('risky');
    }
    // A cell without a row.
    const lost = inWindow(row('Photos', 'File folder').slice(1));
    expect(click(lost, lost.elements[0])).toBe('risky');
  });

  it('is not opened by a button without a question', () => {
    for (const kind of ['Button', 'MenuItem', 'SplitButton']) for (const name of ['Open', 'Open with', 'Open\tEnter']) {
      const o = made([{ kind, name }]);
      expect(presses(o, o.elements[0]), name).toEqual(all('risky'));
    }
    // In a dialog, "Open" gives the file to the app.
    expect(click(DIALOG, find(DIALOG, (e) => e.kind === 'Pane' && e.automationId === '1'))).toBe('safe');
    const save = made([{ name: 'Save', automationId: '1' }, { kind: 'Edit', name: 'File name:', automationId: '1148', editable: true, value: 'notes' }], WINDOWS.dialog);
    expect(click(save, save.elements[0])).toBe('safe');
  });

  it('is free everywhere else', () => {
    for (const window of [{ process: 'spotify' }, { process: 'spotify', dialog: true as const, title: 'Preferences' }]) for (const kind of ['ListItem', 'Text', 'DataItem']) {
      const o = made([{ kind, name: 'Arial' }], window);
      expect(presses(o, o.elements[0]), kind).toEqual(all('safe'));
    }
  });
});

describe('the recorded windows', () => {
  it('open the folder and the note without a question, and no program', () => {
    for (const label of ['explorer, folder open', 'explorer, address bar focused', 'file dialog', 'file dialog, address focused']) {
      const o = recorded.get(label)!;
      for (const e of o.elements.filter((e) => e.kind === 'ListItem' && !e.context)) {
        expect(presses(o, e), `${label}: ${e.name}`).toEqual(all(['yapyap-folder', 'yapyap-note.txt'].includes(e.name) ? 'safe' : 'risky'));
      }
    }
    for (const [label, o] of recorded) for (const e of o.elements.filter((e) => /yapyap-(?:app|installer|link|power|script)/.test(e.name + (e.value ?? '')))) {
      expect(click(o, e), `${label}: ${e.name}`).toBe('risky');
      for (const combo of ['enter', 'space']) expect(key(o, e, combo), `${label}: ${e.name}`).toBe('risky');
    }
  });

  it('leave everyday steps free', () => {
    const tree = (o: AgentObservation) => find(o, (e) => e.kind === 'TreeItem');
    const everyday: [string, AgentObservation, AgentElement][] = [
      ['open Downloads', FOLDER, tree(FOLDER)], ['open a subfolder', FOLDER, named(FOLDER, 'yapyap-folder')], ['select a document', FOLDER, named(FOLDER, 'yapyap-note.txt')],
      ['search', FOLDER, named(FOLDER, ' Search yapyap-check')], ['sort by a column', FOLDER, named(FOLDER, 'Date modified')], ['sort', FOLDER, named(FOLDER, 'Sort')], ['view', FOLDER, named(FOLDER, 'View')],
      ['breadcrumb', FOLDER, named(FOLDER, 'scratchpad')], ['back', FOLDER, named(FOLDER, 'Back')], ['forward', FOLDER, named(FOLDER, 'Forward')], ['forward in a dialog', DIALOG, named(DIALOG, 'Forward (Alt + Right Arrow)')], ['open a folder in a dialog', DIALOG, named(DIALOG, 'yapyap-folder')], ['a folder on the left in a dialog', DIALOG, tree(DIALOG)],
      ['file name in a dialog', DIALOG, named(DIALOG, 'File name:')], ['cancel a dialog', DIALOG, named(DIALOG, 'Cancel')], ['new folder in a dialog', DIALOG, named(DIALOG, 'New folder')],
    ];
    for (const [what, o, e] of everyday) expect(click(o, e), what).toBe('safe');
    expect(agentActionRisk({ action: 'scroll', direction: 'down' }, FOLDER)).toBe('safe');
    const old = made([...OLD_BAR, ...['Documents', 'Pictures'].map((name) => ({ kind: 'SplitButton', name }))]);
    for (const e of old.elements.filter((e) => e.kind !== 'Pane')) expect(click(old, e), e.name).toBe('safe');
  });
});
