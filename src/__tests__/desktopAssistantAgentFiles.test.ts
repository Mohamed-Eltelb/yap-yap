// What agent mode does in File Explorer, file dialogs, the Run box and Start, checked on the controls that the real windows
// reported (Windows 11). Names that held user data are replaced, and places are made up: the recording has none.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_KEYS, agentActionRisk, agentActionVerdict, modelObservation, type AgentElement, type AgentObservation } from '../../electron/desktopAssistantAgentActions';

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
/** With the focus on this one. The recordings say nothing about what was selected, so this is INVENTED: an item with the focus is the one selected. */
const focusOn = (o: AgentObservation, element: AgentElement, selection: string | undefined = '1 this'): AgentObservation => ({
  ...o, elements: o.elements.map(({ focused: _, selection: __, ...e }) => (e.id === element.id ? { ...e, focused: true, ...(selection ? { selection } : {}) } : e)),
});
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

  // INVENTED names and titles. The ids of the groups around the two boxes were read from a real Windows 11.
  const bars = (address: string, search: string, title: string, ids: (string | undefined)[] = ['PART_AutoSuggestBox', 'FileExplorerSearchBox']) =>
    made([address, search].map((name, i) => ({ kind: 'Edit', name, automationId: 'TextBox', editable: true, value: '', ...(ids[i] ? { parentId: ids[i] } : {}) })), { title });
  const BARS = [
    ['Address Bar', ' Search Documents', ['Documents - File Explorer', 'Address - Search Results in Documents - File Explorer', 'Address Bar - File Explorer', 'Search - File Explorer', 'Documents and 2 more tabs - File Explorer', 'C:\\Users\\Ana\\Documents', '']],
    ['Adressleiste', ' Dokumente durchsuchen', ['Dokumente – Datei-Explorer', 'Adr – Suchergebnisse in Dokumente – Datei-Explorer', 'Adressleiste – Datei-Explorer', 'Dokumente und 2 weitere Registerkarten – Datei-Explorer']],
    ['アドレス バー', ' ドキュメントの検索', ['ドキュメント - エクスプローラー', 'アド - ドキュメント の検索結果 - エクスプローラー']],
  ] as const;

  it('is told from the search box by its place, whatever the title and the language are', () => {
    for (const [address, search, titles] of BARS) for (const title of titles) {
      const o = bars(address, search, title);
      expect(o.elements.map((e) => type(o, e, 'cats')), title).toEqual(['refused', 'safe']);
      for (const combo of ['enter', 'space', 'a', 'shift+a', 'ctrl+v', 'ctrl+alt+e', 'ctrl+m']) expect(key(o, o.elements[0], combo), `${title}: ${combo}`).toBe('refused');
      // Where the place is not known, only the English name of the search box tells. The address bar has one name, whatever is searched for.
      const placeless = bars(address, search, title, []);
      expect(placeless.elements.map((e) => type(placeless, e, 'cats')), title).toEqual(['refused', address === 'Address Bar' ? 'safe' : 'refused']);
      // A place nobody knows is not the one of the search box.
      const other = bars(address, search, title, ['SomeBox', 'SomeBox']);
      expect(other.elements.map((e) => type(other, e, 'cats')), title).toEqual(['refused', 'refused']);
    }
  });

  it('is found in Windows 10 and in the programs that start things', () => {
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

  // INVENTED names, in the word orders of other languages.
  it('is not run by a button that names its text, whatever the word order', () => {
    const address = (value?: string): Partial<AgentElement>[] => [{ ...OLD_ADDRESS, value }, { kind: 'Edit', name: 'Adressleiste', automationId: 'TextBox', editable: true, value }];
    for (const bar of [...address('cmd'), ...address(undefined)]) for (const window of [{}, { process: 'notepad', dialog: true as const, title: 'Open' }]) {
      if (window.dialog && bar.automationId === 'TextBox') continue;
      for (const name of ['"cmd" へ移動', '"cmd" öğesine git', 'Zu "cmd" wechseln', '「cmd」へ移動', 'Go to "cmd"', ...(bar.value ? ['Zu CMD wechseln', 'cmd'] : [])]) {
        const o = made([{ name }, bar], window);
        expect(presses(o, o.elements[0]), name).toEqual(all('risky'));
      }
      // A button with a shortcut behind the name of a folder goes there.
      for (const name of ['Back to Pictures (Alt + Left Arrow)', 'Up to "Ana" (Alt + Up Arrow)', 'Refresh "Documents" (F5)', 'Nach oben zu "Ana" (ALT+NACH-OBEN)', 'Sort', 'Close']) {
        const o = made([{ name }, bar], window);
        expect(click(o, o.elements[0]), name).toBe('safe');
      }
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
  const WINDOWS = { explorer: {}, desktop: { title: 'Desktop', className: 'Progman' }, dialog: { process: 'notepad', dialog: true as const, title: 'Open' } };
  /** The desktop has none of the parts of the other two. */
  const inWindow = (rows: Partial<AgentElement>[], where: keyof typeof WINDOWS = 'explorer') => made([...rows, ...(where === 'desktop' ? [] : [{ kind: 'Edit', name: 'Search Box', automationId: 'SearchEditBox', editable: true as const }])], WINDOWS[where]);
  const item = (name: string, type?: string, where: keyof typeof WINDOWS = 'explorer') => {
    const o = inWindow(row(name, type), where);
    const [whole, cell] = [presses(o, o.elements[0]), click(o, o.elements[1])];
    expect(cell, `the name of ${name}`).toBe(whole[0]);
    return whole;
  };

  it.each(['explorer', 'desktop', 'dialog'] as const)('opens a folder, a drive and an ordinary document (%s)', (where) => {
    for (const type of ['File folder', 'System Folder', 'Local Disk', 'USB Drive', 'Network Drive']) for (const name of ['Photos', 'v1.2', 'calc', 'node.js', 'setup.exe']) expect(item(name, type, where), `${name} ${type}`).toEqual(all('safe'));
    for (const type of [undefined, 'Local Disk', 'Network Drive']) expect(item('Windows (C:)', type, where)).toEqual(all('safe'));
    for (const [name, type] of [['notes.txt', 'Text Document'], ['report.pdf', 'Microsoft Edge PDF Document'], ['REPORT.PDF', 'PDF-Datei'], ['a.docx', 'Microsoft Word Document'], ['a.xlsx', 'Microsoft Excel Worksheet'], ['a.pptx', 'Microsoft PowerPoint Presentation'],
      ['a.csv', 'Microsoft Excel Comma Separated Values File'], ['a.jpg', 'JPG File'], ['photo.png', 'PNG File'], ['a.gif', 'GIF File'], ['a.mp3', 'MP3 File'], ['a.mp4', 'VLC media file (.mp4)'], ['v1.2 final.pdf', 'PDF File'], ['تقرير.pdf', 'PDF Document']]) {
      expect(item(name, type, where), `${name} ${type}`).toEqual(all('safe'));
      // Windows always hides the ending of a shortcut, so a name alone proves nothing.
      expect(item(name, undefined, where), name).toEqual(all('risky'));
    }
    for (const [name, type] of [['a.jpg', 'JPEG image'], ['a.jpeg', 'JPG File'], ['a.tif', 'TIFF Image'], ['a.log', 'Text Document'], ['a.pdf', 'Adobe Acrobat Document'], ['a.bmp', 'Bitmap image'], ['a.md', 'Markdown Source File'], ['a.pdf', 'Fichier PDF'], ['a.pdf', 'PDF ファイル'], ['a.pdf', 'PDF文件']]) {
      expect(item(name, type, where), `${name} ${type}`).toEqual(all('safe'));
    }
  });

  // Windows hides endings unless it is told not to, so "invoice.pdf" can be "invoice.pdf.msc".
  // The first eight were read from a real Windows, the others are INVENTED or from memory.
  it.each(['explorer', 'desktop', 'dialog'] as const)('asks when the type is not known for the ending that is shown (%s)', (where) => {
    for (const type of ['Microsoft Common Console Document', 'Compiled HTML Help file', 'Python File (no console)', 'Python Source File', 'MSIX File', 'APPX File', 'WS File', 'Disc Image File',
      'Text Document', 'Microsoft Word Document', 'Document', 'File', 'PDFXML Document', 'XPDF File', 'JPG File', 'Virtual Hard Disk', 'Search Folder', 'Configuration settings', 'Microsoft Common Console-Dokument', 'Python-Datei']) {
      expect(item('invoice.pdf', type, where), type).toEqual(all('risky'));
    }
    for (const [name, type] of [['a.tif', 'Security Certificate'], ['a.log', 'Security Catalog'], ['a.txt', 'Microsoft Word Document'], ['a.docx', 'Text Document'], ['a.docx', 'Microsoft Word Macro-Enabled Document'], ['a.mp4', 'MP3 File'], ['payload', 'Virtual Hard Disk'], ['payload', 'Saved Folder']]) {
      expect(item(name, type, where), `${name} ${type}`).toEqual(all('risky'));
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

  // Windows allows these colons in the name of a file, but not the real one.
  it.each(['explorer', 'desktop', 'dialog'] as const)('is not a drive because its name looks like one (%s)', (where) => {
    for (const colon of ['\uff1a', '\ufe55', '\ufe13', '\ua789', '\u2236', '\u200b:']) for (const type of [undefined, 'Shortcut', 'Application']) {
      expect(item(`Windows (C${colon})`, type, where), `${colon} ${type}`).toEqual(all('risky'));
    }
    for (const type of ['Shortcut', 'Application', 'Verknüpfung', '']) expect(item('Windows (C:)', type, where), type).toEqual(all('risky'));
  });

  it('is judged whatever kind it has', () => {
    for (const kind of ['ListItem', 'DataItem', 'Text', 'Image', 'Custom', 'Group', 'Pane']) {
      const o = inWindow([{ kind, name: 'payload', bounds: shot.window }, { kind, name: 'notes.txt', bounds: { left: 0, top: -900, right: 9, bottom: -880 } }]);
      for (const e of o.elements.slice(0, 2)) expect(presses(o, e), `${kind} ${e.name}`).toEqual(all('risky'));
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

  // Windows opens everything that is selected, not only the item with the focus.
  it('opens with a key only when it is the one that is selected', () => {
    const verdict = (o: AgentObservation, e: AgentElement, combo: string, selection: string | undefined) => agentActionVerdict({ action: 'keys', combo, ...PLAIN }, focusOn(o, e, selection));
    const folder = (where: keyof typeof WINDOWS) => inWindow([...row('Photos', 'File folder'), ...row('notes.txt', 'Text Document', 0, 20), ...row('payload', 'Application', 0, 40)], where);
    for (const o of [...(['explorer', 'desktop', 'dialog'] as const).map(folder), FOLDER, DIALOG]) {
      const items = o.elements.filter((e) => /^(?:Photos|notes\.txt|yapyap-folder|yapyap-note\.txt)$/.test(e.name) && e.kind === 'ListItem');
      expect(items).toHaveLength(2);
      for (const e of items) for (const combo of ['enter', 'space']) {
        expect(verdict(o, e, combo, '1 this'), e.name).toEqual({ risk: 'safe', reasons: [] });
        // Several, none, another one, or nobody knows.
        for (const selection of ['2', '3000', '0', '1', '']) expect(verdict(o, e, combo, selection), `${e.name} ${selection}`).toEqual({ risk: 'risky', reasons: ['program'] });
        // A click selects only what it is on, and selecting everything opens nothing.
        expect(click(focusOn(o, e, '3'), e)).toBe('safe');
        expect(verdict(o, e, 'ctrl+a', '3').risk).toBe('safe');
      }
    }
    const cell = find(FOLDER, (e) => e.automationId === 'System.ItemTypeText' && e.value === 'Text Document');
    expect([verdict(FOLDER, cell, 'enter', '2').risk, verdict(FOLDER, cell, 'space', '2').risk]).toEqual(['risky', 'risky']);
    const name = find(FOLDER, (e) => e.automationId === 'System.ItemNameDisplay' && e.value === 'yapyap-note.txt');
    expect([...verdict(FOLDER, name, 'enter', '2').reasons].sort()).toEqual(['program', 'send']);
    expect(verdict(FOLDER, name, 'enter', '1 this').reasons).toEqual(['send']);
    expect(verdict(FOLDER, name, 'space', '2').reasons).toEqual(['program']);
    // With the focus on the name, Delete is about the file and not about its letters.
    for (const selection of ['1 this', '2']) expect(verdict(FOLDER, name, 'delete', selection).reasons).toEqual(['shortcut']);
    for (const combo of ['ctrl+enter', 'shift+enter']) expect(verdict(FOLDER, named(FOLDER, 'yapyap-note.txt'), combo, '2').reasons).toContain('program');
    // Not about a button in the same window, or a list somewhere else.
    expect(verdict(FOLDER, named(FOLDER, 'Sort'), 'enter', undefined).risk).toBe('safe');
    const songs = made([{ kind: 'ListItem', name: 'Song' }], { process: 'spotify' });
    expect(verdict(songs, songs.elements[0], 'enter', undefined).risk).toBe('safe');
  });

  it('keeps the selection and the class of the window from the AI', () => {
    const o = focusOn(made([{ kind: 'ListItem', name: 'Photos' }], WINDOWS.desktop), made([{}]).elements[0], '3');
    const told = { ...o, elements: o.elements.map((e) => ({ ...e, selectionMark: 'mark', selectedNames: ['other.txt'] })) };
    expect(JSON.stringify(modelObservation(told))).not.toMatch(/Progman|className|select|mark|other/);
  });

  it('is not opened by a button that only names its shortcut', () => {
    const beside = (name: string, value: string) => { const o = made([{ name }, { ...OLD_ADDRESS, value }]); return click(o, o.elements[0]); };
    for (const value of ['Documents', 'documents', 'Doc', 'C:\\Users\\Ana\\Documents']) {
      for (const name of ['Refresh "Documents" (F5)', 'Up to "Documents" (Alt + Up Arrow)', '"Documents" aktualisieren (F5)', 'Nach oben zu "Documents" (ALT+NACH-OBEN)']) expect(beside(name, value), `${name} ${value}`).toBe('safe');
      for (const name of ['Go to "Documents"', '"Documents" (2)']) expect(beside(name, 'Documents'), name).toBe('risky');
    }
    // Whatever was typed can look like a shortcut too.
    for (const value of ['cmd (F5)', 'cmd (a + b)']) for (const name of [`Go to "${value}"`, `Go to ${value}`]) expect(beside(name, value), name).toBe('risky');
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

  it('is one in every window with a sign of files', () => {
    const payload = { kind: 'ListItem', name: 'payload' };
    for (const sign of [{ kind: 'Pane', name: 'Shell Folder View', automationId: 'listview' }, { kind: 'Pane', name: 'Control Host', automationId: 'ProperTreeHost' }, { kind: 'Edit', name: 'Adressleiste', automationId: 'TextBox', editable: true as const }, OLD_ADDRESS,
      { kind: 'Edit', name: 'Suchfeld', automationId: 'SearchEditBox' }, { kind: 'Edit', name: 'Name', automationId: 'System.ItemNameDisplay' }]) {
      const o = made([payload, sign]);
      expect(presses(o, o.elements[0]), sign.automationId).toEqual(all('risky'));
    }
    // The desktop, whatever it is called, and a window whose class could not be read.
    for (const className of ['Progman', 'WorkerW', '', undefined]) for (const title of ['Program Manager', 'Desktop', '']) {
      const o = made([payload], { title, className });
      expect(presses(o, o.elements[0]), `${className} ${title}`).toEqual(all('risky'));
    }
  });

  // Reading a window stops when it takes too long, and the item with the focus is always told.
  it('is one in every window of File Explorer, however little of it was read', () => {
    for (const className of ['CabinetWClass', 'ExploreWClass', 'SomethingNew']) for (const window of [{ className }, { className, dialog: true as const }]) {
      for (const name of ['setup', 'invoice', 'invoice.pdf', 'Paint.NET', 'setup.exe']) {
        const o = made([{ kind: 'ListItem', name }], window);
        expect(presses(o, o.elements[0]), `${className} ${name}`).toEqual(all('risky'));
        for (const selection of ['1 this', '3', '']) expect(agentActionVerdict({ action: 'keys', combo: 'enter', ...PLAIN }, focusOn(o, o.elements[0], selection))).toEqual({ risk: 'risky', reasons: ['program'] });
      }
    }
  });

  // INVENTED: what Task View lists was never recorded. The names of its windows stand in a file of Windows 11.
  it.each(['XamlExplorerHostIslandWindow', 'MultitaskingViewFrame'])('is not one where Windows shows the open windows (%s)', (className) => {
    for (const title of ['Task View', 'Aktive Anwendungen', 'タスク ビュー', 'Task Switching', 'Program Manager', '']) {
      const o = made([{ kind: 'ListItem', name: 'Report - Word' }, { kind: 'ListItem', name: 'Desktop 2' }, { kind: 'ListItem', name: 'setup.exe' }], { title, className });
      expect(o.elements.map((e) => click(o, e)), title).toEqual(['safe', 'safe', 'risky']);
      // An address bar without a name is one there too.
      const bar = made([{ kind: 'Pane', editable: true }], { title, className });
      expect(type(bar, bar.elements[0])).toBe('refused');
    }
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
