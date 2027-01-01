// Mac context capture through JavaScript for Automation (osascript -l JavaScript).
// Reading the frontmost app and the focused field needs the Accessibility permission that
// pasting already uses. Reading a browser's address sends that browser an Apple event, so macOS
// asks once per browser. Every read fails quietly, leaving just the app name.
import type { FocusedField } from './pasteCorrections';
import { SELECTION_LIMIT } from './selectionLimit';

/** Browsers whose address the probe reads, by process name. Firefox offers no scripting for it. */
export const MAC_WEBKIT_BROWSERS = ['Safari', 'Safari Technology Preview', 'Orion'];
export const MAC_CHROMIUM_BROWSERS = [
  'Google Chrome', 'Google Chrome Beta', 'Google Chrome Canary', 'Chromium', 'Microsoft Edge',
  'Brave Browser', 'Vivaldi', 'Opera', 'Arc',
];

/** Field text past this length is not read: the paste could sit anywhere in it. */
export const MAC_FIELD_LIMIT = 12_000;

/**
 * The script for one read. "context" returns the frontmost app and, for a known browser that is
 * frontmost (so nothing is launched), its address. "field" returns the focused field's text.
 * "caret" returns that field's text and selection, so dictation can continue at the caret.
 * "selection" returns the text selected in the focused element, read-only text included.
 * Password fields are never read. Sizes are capped in the script so the output stays small.
 */
export function macProbe(command: 'context' | 'field' | 'selection' | 'caret'): string {
  return `
function readAttribute(element, name) {
  try { return element.attributes.byName(name).value(); } catch (error) { return undefined; }
}

function pair(value) {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite) ? value : null;
}

function readString(element, name) {
  var value = readAttribute(element, name);
  return typeof value === 'string' ? value : null;
}

function settable(element, name) {
  try { return element.attributes.byName(name).settable() === true; } catch (error) { return false; }
}

// System Events exposes AX attributes, so use the process, window and control together.
// Without enough identifying information the selection can still be used in an answer.
function selectionTarget(process, element, role) {
  var pid;
  try { pid = process.unixId(); } catch (error) { return undefined; }
  var window = readAttribute(element, 'AXWindow') || readAttribute(process, 'AXFocusedWindow');
  if (!(pid > 0) || !window) return undefined;
  var windowId = readString(window, 'AXIdentifier');
  var title = readString(window, 'AXTitle');
  var document = readString(window, 'AXDocument');
  var windowPosition = pair(readAttribute(window, 'AXPosition'));
  var windowSize = pair(readAttribute(window, 'AXSize'));
  if (!windowId && !((title || document) && windowPosition && windowSize)) return undefined;
  var fieldId = readString(element, 'AXIdentifier');
  var fieldPosition = pair(readAttribute(element, 'AXPosition'));
  var fieldSize = pair(readAttribute(element, 'AXSize'));
  if (!fieldId && !(fieldPosition && fieldSize)) return undefined;
  var selectedRange = readAttribute(element, 'AXSelectedTextRange');
  var range = pair(selectedRange) || (selectedRange && pair([selectedRange.location, selectedRange.length]));
  if (!range || !range.every(Number.isSafeInteger) || range[0] < 0 || range[1] <= 0) return undefined;
  return JSON.stringify([
    pid, windowId, title, document, windowPosition, windowSize,
    role, fieldId, readString(element, 'AXDescription'), fieldPosition, fieldSize, range
  ]);
}

// The focused element's selection as JSON, '{}' when there is none, or 'password'.
function readSelection(process) {
  try {
    var element = process.attributes.byName('AXFocusedUIElement').value();
    var read = function (name) {
      try { return element.attributes.byName(name).value(); } catch (error) { return undefined; }
    };
    var role = read('AXRole');
    if (role === 'AXSecureTextField' || read('AXSubrole') === 'AXSecureTextField') return 'password';
    var selected = read('AXSelectedText');
    if (typeof selected !== 'string' || !selected) return '{}';
    var editable = (role === 'AXTextField' || role === 'AXTextArea' || role === 'AXComboBox')
      && read('AXEnabled') !== false && read('AXEditable') !== false
      && (settable(element, 'AXSelectedText') || settable(element, 'AXValue'));
    return JSON.stringify({
      text: selected.slice(0, ${SELECTION_LIMIT} + 1),
      editable: editable,
      macTarget: editable ? selectionTarget(process, element, role) : undefined
    });
  } catch (error) {
    return '{}';
  }
}

function run() {
  var command = ${JSON.stringify(command)};
  var webkit = ${JSON.stringify(MAC_WEBKIT_BROWSERS)};
  var chromium = ${JSON.stringify(MAC_CHROMIUM_BROWSERS)};
  var out = {};
  var process;
  try {
    process = Application('System Events').processes.whose({ frontmost: true })[0];
    out.application = process.name();
  } catch (error) {
    return '{}';
  }
  if (command === 'context') {
    try {
      if (webkit.indexOf(out.application) >= 0) out.address = Application(out.application).windows[0].currentTab.url();
      else if (chromium.indexOf(out.application) >= 0) out.address = Application(out.application).windows[0].activeTab.url();
    } catch (error) {}
    if (typeof out.address === 'string') out.address = out.address.slice(0, 2048);
    else delete out.address;
    return JSON.stringify(out);
  }
  if (command === 'caret') {
    try {
      var caretElement = process.attributes.byName('AXFocusedUIElement').value();
      var caretRead = function (name) {
        try { return caretElement.attributes.byName(name).value(); } catch (error) { return undefined; }
      };
      var caretRole = caretRead('AXRole');
      if (caretRole === 'AXSecureTextField' || caretRead('AXSubrole') === 'AXSecureTextField') return '{}';
      var caretText = caretRead('AXValue');
      if (typeof caretText !== 'string' || caretText.length > ${MAC_FIELD_LIMIT}) return '{}';
      var selectedRange = caretRead('AXSelectedTextRange');
      var range = pair(selectedRange) || (selectedRange && pair([selectedRange.location, selectedRange.length]));
      var selected = caretRead('AXSelectedText');
      return JSON.stringify({
        text: caretText,
        selected: typeof selected === 'string' ? selected : '',
        range: range
      });
    } catch (error) {
      return '{}';
    }
  }
  if (command === 'selection') {
    // Chromium browsers and Electron apps (Slack, Discord, VS Code) build their accessibility tree
    // only when asked. Electron listens for AXManualAccessibility, which has no side effects and
    // stays on. Browsers need AXEnhancedUserInterface, which can make window animations jumpy and
    // confuse window managers, so it is switched off again after the read.
    var flag = chromium.indexOf(out.application) >= 0 ? 'AXEnhancedUserInterface' : 'AXManualAccessibility';
    var switched = false;
    try {
      var on;
      try { on = process.attributes.byName(flag).value(); } catch (error) {}
      if (on !== true) {
        process.attributes.byName(flag).value = true;
        switched = true;
      }
    } catch (error) {}
    // A tree that was just switched on fills in over a few tens of milliseconds.
    var found = '{}';
    for (var attempt = 0; attempt < (switched ? 8 : 1); attempt++) {
      if (attempt && typeof delay === 'function') delay(0.08);
      found = readSelection(process);
      if (found !== '{}') break;
    }
    if (switched && flag === 'AXEnhancedUserInterface') {
      try { process.attributes.byName(flag).value = false; } catch (error) {}
    }
    return found === 'password' ? '{}' : found;
  }
  try {
    var element = process.attributes.byName('AXFocusedUIElement').value();
    var read = function (name) {
      try { return element.attributes.byName(name).value(); } catch (error) { return undefined; }
    };
    var role = read('AXRole');
    if (role === 'AXSecureTextField' || read('AXSubrole') === 'AXSecureTextField') return '{}';
    var text = read('AXValue');
    if (typeof text !== 'string' || text.length > ${MAC_FIELD_LIMIT}) return '{}';
    var position = read('AXPosition');
    var id = [process.unixId(), role, read('AXIdentifier') || '', read('AXDescription') || '', position ? String(position) : ''];
    return JSON.stringify({ field: id.join('|'), text: text });
  } catch (error) {
    return '{}';
  }
}`;
}

function parse(output: string): Record<string, unknown> | undefined {
  try {
    const data: unknown = JSON.parse(output);
    return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/** The app, and a browser's address, from a "context" read. Text near the caret is not read on Mac yet. */
export function parseMacContext(output: string): { application: string; address?: string } | undefined {
  const data = parse(output);
  const application = typeof data?.application === 'string' ? data.application.trim().slice(0, 100) : '';
  if (!application) return undefined;
  return typeof data?.address === 'string' ? { application, address: data.address } : { application };
}

/**
 * Caret offset in the field text. System Events often reports an empty selection as
 * [caret + 1, caret], and a selection as a 1-based inclusive [start, end].
 */
export function macCaretOffset(text: string, range: unknown, selected = ''): number | undefined {
  const pair = Array.isArray(range) && range.length === 2 && range.every((value) => Number.isSafeInteger(value))
    ? range as [number, number] : undefined;
  if (!pair) return undefined;
  const [start, end] = pair;
  if (!selected && start === end + 1 && end >= 0 && end <= text.length) return end;
  if (start >= 0 && end >= 0 && start + end <= text.length && (!selected || text.slice(start, start + end) === selected)) {
    return start;
  }
  if (selected && start >= 1 && end >= start && end <= text.length && text.slice(start - 1, end) === selected) {
    return start - 1;
  }
  if (!selected && end === 0 && start >= 0 && start <= text.length) return start;
  if (!selected && end === 0 && start === text.length + 1) return text.length;
  return undefined;
}

/** Text beside the caret from a "caret" read. */
export function parseMacCaret(output: string): { textBefore: string; textAfter: string } | undefined {
  const data = parse(output);
  if (typeof data?.text !== 'string' || data.text.length > MAC_FIELD_LIMIT) return undefined;
  const selected = typeof data.selected === 'string' ? data.selected : '';
  const offset = macCaretOffset(data.text, data.range, selected);
  if (offset === undefined) return undefined;
  const afterStart = offset + selected.length;
  return { textBefore: data.text.slice(0, offset), textAfter: data.text.slice(afterStart) };
}

/** The focused field from a "field" read. */
export function parseMacField(output: string): FocusedField | undefined {
  const data = parse(output);
  if (typeof data?.field !== 'string' || !data.field || typeof data.text !== 'string') return undefined;
  if (data.text.length > MAC_FIELD_LIMIT) return undefined;
  return { field: data.field, text: data.text };
}
