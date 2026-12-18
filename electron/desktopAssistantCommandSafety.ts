/**
 * Whether a PowerShell command only reads information, so "Approve for me" may run it without asking.
 * Deliberately narrow: anything it does not recognise as reading needs approval. A wrong "no" costs
 * one click; a wrong "yes" could change the user's PC.
 */

// Cmdlet verbs that only read, format or test. Get-Credential and Get-Clipboard are excluded below.
const readVerbs = new Set(['get', 'select', 'where', 'sort', 'measure', 'format', 'test', 'resolve', 'group',
  'convertto', 'compare', 'split', 'join', 'out-string']);
const blockedCmdlets = new Set(['get-credential', 'get-clipboard', 'out-file', 'out-printer', 'out-gridview']);
// Aliases PowerShell resolves to reading cmdlets.
const readAliases = new Set(['ls', 'dir', 'gci', 'cat', 'type', 'gc', 'gp', 'gi', 'gps', 'ps', 'gsv', 'gcm', 'gal',
  'where', '?', 'select', 'sort', 'measure', 'ft', 'fl', 'fw', 'group', 'pwd', 'gl', 'echo', 'write-output']);
// Programs that only report, with the arguments that keep them read-only.
const readPrograms: Record<string, RegExp> = {
  ipconfig: /^(?:\s+\/(?:all|displaydns))?\s*$/i,
  whoami: /^(?:\s+\/[a-z]+)*\s*$/i,
  hostname: /^\s*$/,
  systeminfo: /^\s*$/,
  'where.exe': /^(?:\s+[\w.*-]+)+\s*$/i,
  tasklist: /^(?:\s+\/(?:v|svc|fo\s+\w+|fi\s+"[^"]*"))*\s*$/i,
  netstat: /^(?:\s+-[a-z]+)*\s*$/i,
  nslookup: /^\s+[\w.-]+\s*$/i,
  ping: /^(?:\s+-n\s+\d)?\s+[\w.-]+\s*$/i,
  driverquery: /^(?:\s+\/v)?\s*$/i,
  ver: /^\s*$/,
  'winget': /^\s+(?:list|show|search)(?:\s+[\w.\- "'-]+)?\s*$/i,
  reg: /^\s+query\s+"?HK(?:LM|CU|CR|U|CC)\\[^"&|;<>]*"?(?:\s+\/[vsfe]+(?:\s+[\w-]+)?)*\s*$/i,
};

function stripStrings(command: string): string {
  // Single-quoted strings never expand; double-quoted ones may run $( ) code, which the caller refuses.
  return command.replace(/'(?:[^']|'')*'/g, "''");
}

export function isReadOnlyDesktopAssistantCommand(command: string): boolean {
  if (!command.trim() || command.length > 600) return false;
  const code = stripStrings(command);
  // No redirection, call operators, subexpressions, .NET calls, method calls, encoded or nested shells.
  if (/[>`]|&|\$\(|@\(|::|\.\s*\w+\s*\(|\b(?:iex|icm|invoke-\w+|start-\w+|powershell|pwsh|cmd|wmic|bitsadmin|certutil)\b|-enc|-command/i.test(code)) return false;
  // Double-quoted strings expand variables and $( ) code: allow them only without a $.
  if ((code.match(/"/g) ?? []).length % 2 || (code.match(/"[^"]*"/g) ?? []).some(text => text.includes('$'))) return false;
  // Every cmdlet named anywhere, including inside { } blocks, must read.
  for (const [cmdlet] of code.matchAll(/\b[a-z]+-[a-z]+\b/gi)) {
    const name = cmdlet.toLowerCase();
    const verb = name.split('-')[0];
    if (blockedCmdlets.has(name)) return false;
    if (!readVerbs.has(verb) && !readVerbs.has(name) && name !== 'write-output') {
      // A parameter value like -Name Mozilla-Firefox is not a cmdlet, but we cannot tell: refuse.
      return false;
    }
  }
  // Each pipeline stage or statement must start with a reading command or a plain expression.
  for (const stage of code.split(/[|;\n]/)) {
    const text = stage.trim().replace(/^[({\s]+/, '').replace(/^\$[\w:]+\s*=\s*/, '').replace(/^[({\s]+/, '');
    if (!text || /^[}\s)]*$/.test(text)) continue;
    const first = /^[^\s{}()]+/.exec(text)?.[0].toLowerCase() ?? '';
    if (/^\$[\w:]+(?:\.[\w]+)*$/.test(first) || /^\$_/.test(first)) continue;
    if (/^[a-z]+-[a-z]+$/.test(first)) continue; // checked above
    if (readAliases.has(first)) continue;
    const program = first.replace(/\.exe$/, '') === 'where' ? 'where.exe' : first.replace(/\.exe$/, '');
    const rule = readPrograms[program];
    if (rule && rule.test(text.slice(first.length))) continue;
    return false;
  }
  return true;
}

export type DesktopAssistantCommandApproval = 'ask' | 'safe' | 'full';

export function isDesktopAssistantCommandApproval(value: unknown): value is DesktopAssistantCommandApproval {
  return value === 'ask' || value === 'safe' || value === 'full';
}

// Reading a file's contents only reads, but on its own it could hand private text to the AI provider.
const readsFileContents = /(?:^|[\s|;({])(?:get-content|gc|cat|type)(?=$|[\s|;)}])/i;

/**
 * Whether a command the model proposed may run without the user pressing Run. "Approve for me" runs
 * read-only commands that do not read a file's contents; "Full access" runs everything, as its
 * setting says. Anything that may change the PC still shows its warning in "Ask".
 */
export function runsWithoutApproval(command: string, approval: DesktopAssistantCommandApproval): boolean {
  if (approval === 'full') return true;
  return approval === 'safe' && isReadOnlyDesktopAssistantCommand(command) && !readsFileContents.test(command);
}
