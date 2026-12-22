/**
 * Whether a PowerShell command only reads information, so it may run without asking.
 * Deliberately narrow: anything it does not recognise as reading needs approval. A wrong "no" costs
 * one click; a wrong "yes" could change the user's PC.
 */

// Every Get- cmdlet reads. Other verbs do not all: Format-Volume erases a disk, and Measure-Command runs what it measures.
const readCmdlets = new Set(['select-object', 'select-string', 'select-xml', 'where-object', 'sort-object', 'measure-object',
  'format-table', 'format-list', 'format-wide', 'format-custom', 'format-hex', 'test-path', 'test-connection', 'test-netconnection',
  'resolve-path', 'resolve-dnsname', 'group-object', 'convertto-json', 'convertto-csv', 'convertto-html', 'convertto-xml',
  'compare-object', 'split-path', 'join-path', 'join-string', 'out-string', 'write-output']);
const blockedCmdlets = new Set(['get-credential', 'get-clipboard']);
const isReadCmdlet = (name: string) => (/^get-[a-z0-9]+$/.test(name) || readCmdlets.has(name)) && !blockedCmdlets.has(name);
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

/** Stands for the n-th string, so that nothing in a string reads like code. */
const MARK = 0xe000;

/**
 * The command with a mark in place of what is in its strings. Read from left to right, as PowerShell does: a ' inside "it's"
 * begins no string. Undefined when it holds something that is not read here.
 */
function withoutStrings(command: string): { code: string; strings: string[] } | undefined {
  // PowerShell takes curly quotes and long dashes for the plain ones. What follows # or --% is read in another way.
  if (/[\u2013-\u2015\u2018-\u201f`\ue000-\uf8ff]|--%/.test(command)) return undefined;
  const strings: string[] = [];
  let code = '';
  for (let i = 0; i < command.length; i++) {
    const quote = command[i];
    if (quote !== "'" && quote !== '"') {
      if (quote === '#' || (/[\s\p{Cc}\p{Cf}]/u.test(quote) && !' \t\r\n'.includes(quote))) return undefined;
      code += quote;
      continue;
    }
    let text = '';
    for (i++; i < command.length && (command[i] !== quote || command[i + 1] === quote); i++) {
      if (command[i] === quote) i++;
      text += command[i];
    }
    // Not closed, or one that can run code: "$(…)".
    if (i >= command.length || (quote === '"' && /\$(?!\w)/.test(text))) return undefined;
    code += quote + String.fromCharCode(MARK + strings.length) + quote;
    strings.push(text);
  }
  return { code, strings };
}

/** What may come after a value: a property, a comparison or a sum. */
const GOES_ON = /^(?:\.\w+|\[-?\d+\])*\s*(?:$|,|-[a-z]+\b|[-+*/]\s*(?:$|[\d$]))/i;

/** Whether what stands where PowerShell expects a command is one that only reads, or a plain value. `next` is the sign after it. */
function onlyReads(text: string, next: string | undefined, strings: readonly string[]): boolean {
  const command = text.trim().replace(/^(?:(?:!|-not\b)\s*)+(?=$|\$)/i, '');
  if (!command) return next !== '=';
  const value = /^\$\w+(?::\w+)?/.exec(command)?.[0];
  if (value) return next !== '=' && GOES_ON.test(command.slice(value.length));
  const first = /^\S+/.exec(command)![0].toLowerCase();
  if (isReadCmdlet(first) || readAliases.has(first)) return next !== '=';
  const program = first === 'where.exe' ? first : first.replace(/\.exe$/, '');
  // What a bracket gives it would not be seen here: ipconfig (echo /release)
  if (!Object.hasOwn(readPrograms, program) || next === '(' || next === '{' || next === '=') return false;
  const rest = command.slice(first.length).replace(/"([\ue000-\uf8ff])"/g, (_, mark: string) => `"${strings[mark.charCodeAt(0) - MARK]}"`);
  return readPrograms[program].test(rest);
}

export function isReadOnlyDesktopAssistantCommand(command: string): boolean {
  if (!command.trim() || command.length > 600) return false;
  const read = withoutStrings(command);
  if (!read) return false;
  const { code, strings } = read;
  // No redirection, call operators, subexpressions, .NET calls, method calls, encoded or nested shells.
  if (/[<>&]|[$@][({]|::|\.\s*(?:\w+\s*[({]|['"$({])|\+\+|--(?!\w)|\b(?:iex|icm|invoke-\w+|start-\w+|powershell|pwsh|cmd|wmic|bitsadmin|certutil)\b|-enc|-command/i.test(code)) return false;
  // Every cmdlet named anywhere must read. A value like -Name Mozilla-Firefox is not one, but we cannot tell: refuse.
  for (const [cmdlet] of code.matchAll(/\b[a-z]+-[a-z]+\b/gi)) if (!isReadCmdlet(cmdlet.toLowerCase())) return false;
  // PowerShell runs a command after each of these signs, also inside { } and ( ).
  const parts = code.split(/([|;\r\n{}()=])/);
  for (let i = 0; i < parts.length; i += 2) {
    const [before, text, next] = [parts[i - 1], parts[i], parts[i + 1] as string | undefined];
    if (before === ')' || before === '}') {
      if (next === '=' || !GOES_ON.test(text)) return false;
    // Only a variable of its own gets a value: anything else can change a file or a setting.
    } else if (next === '=' && /^\s*\$(?!_\b|ps|input\b|this\b)\w+\s*$/i.test(text)) continue;
    else if (!onlyReads(text, next, strings)) return false;
  }
  return true;
}

export type DesktopAssistantCommandApproval = 'ask' | 'safe';

export function isDesktopAssistantCommandApproval(value: unknown): value is DesktopAssistantCommandApproval {
  return value === 'ask' || value === 'safe';
}

const word = (names: string) => new RegExp(`(?:^|[\\s|;({])(?:${names})(?:\\.exe)?(?=$|[\\s|;)}])`, 'i');
// Reading a file's contents only reads, but on its own it could hand private text to the AI provider.
// Select-String reads the files it is given by path or from a file listing; on other output it only filters.
const readsFileContents = [
  word('get-content|gc|cat|type|format-hex|fhx'),
  /\b(?:select-string|sls)\b[^|;]*-(?:path|literalpath)\b/i,
  /\b(?:get-childitem|gci|dir|ls|get-item|gi)\b[\s\S]*\|\s*(?:select-string|sls)\b/i,
];
// Reaching another machine: a host name can carry data out, and a \\server path sends the user's sign-in
// to that server. Checked on the whole command, because quoted text is where such a path would hide.
const reachesNetwork = [
  word('ping|nslookup|resolve-dnsname|test-connection|test-netconnection|tnc'),
  /\bwinget(?:\.exe)?\s+(?:search|show)\b/i,
  // A \\server path starts a word, a quoted string or a -Param: value; \\?\UNC\server is one too.
  // A doubled backslash after a drive or a registry hive (C:\\Users, HKLM:\\Software), as models often
  // write paths, stays on this PC.
  /(?:^|[\s'"(=,;|]|-\w+:)\\\\[\w.$?-]/,
  /\/\/[\w.?-]/,
  /\s-(?:computername|cn|cimsession|session|pssession)\b/i,
];


/** Folders and names. Any other variable can hold a key. */
const PLAIN_VARIABLES = /\$env:(?:localappdata|appdata|userprofile|temp|tmp|programfiles|programw6432|programdata|commonprogramfiles|systemroot|systemdrive|windir|homedrive|homepath|onedrive|public|computername|username|path|os|number_of_processors|processor_architecture)\b/gi;
/** Installed apps, what starts with Windows, and the version of Windows. Other places can hold passwords. */
const PLAIN_REGISTRY = /\bhk(?:lm|cu):?[\\/]+software[\\/]+(?:wow6432node[\\/]+)?microsoft[\\/]+(?:windows[\\/]+currentversion[\\/]+(?:uninstall|run|runonce|app paths)\b|windows nt[\\/]+currentversion[\\/]*(?=["'\s)]|$))/gi;
/** What it prints goes to the AI provider, so it may not hold keys or passwords. */
function showsSecrets(command: string): boolean {
  const text = command.replace(PLAIN_VARIABLES, ' ').replace(PLAIN_REGISTRY, ' ');
  return /\benv:|\benvironment\b|\bvariable:|\bget-variable\b|win32_(?:process|environment)\b|cim_process\b|command_?line|startinfo/i.test(text)
    || /\bhk(?:lm|cu|cr|u|cc)\b|\bhkey_|\bregistry\b/i.test(text)
    || (text !== command && /\.\.[\\/]/.test(command)) || (/windows nt/i.test(command) && /\s-r(?:ec\w*)?\b|\s\/s\b/i.test(command))
    // All that is known about a process holds how it was started.
    || (/\b(?:get-process|gps|ps)\b/i.test(command) && /\*|convertto-/i.test(command));
}

/** Whether a command can contact another computer, which is how data could leave this PC. */
export function reachesAnotherComputer(command: string): boolean {
  return reachesNetwork.some(rule => rule.test(command));
}

/**
 * Whether a command the model proposed may run without asking: a read-only one that
 * stays on this PC and shows no file's contents, keys or passwords. Commands written after a web search always ask (see the owner).
 */
export function runsWithoutApproval(command: string, approval: DesktopAssistantCommandApproval): boolean {
  return approval === 'safe' && isReadOnlyDesktopAssistantCommand(command)
    && !showsSecrets(command) && ![...readsFileContents, ...reachesNetwork].some(rule => rule.test(command));
}
