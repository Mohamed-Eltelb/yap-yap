// Which words make a press in agent mode ask first. There are two readers: one for text on the screen, which is taken as it
// stands, and one for the English the model writes about a press, which may be inflected or split. Both are built from the
// lists below, so they cannot drift apart. A card for an everyday press is a fault too: people stop reading cards.
import { isRiskyDesktopAssistantControl } from './desktopAssistantRequest';

// --- Plain letters ---------------------------------------------------------------------------------------------

// Text is judged after it is made plain: look-alike, invisible and odd-width characters must not hide a word.
export const CONTROLS = /\p{Cc}/gu;
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const STROKE_LETTERS: Record<string, string> = {
  đ: 'd', Đ: 'D', ł: 'l', Ł: 'L', ø: 'o', Ø: 'O', ħ: 'h', Ħ: 'H', ŧ: 't', Ŧ: 'T', ı: 'i', ƀ: 'b', ƶ: 'z', Ƶ: 'Z', ǥ: 'g', Ǥ: 'G',
  ð: 'd', Ð: 'D', þ: 'p', Þ: 'P', ŋ: 'n', Ŋ: 'N',
};
/**
 * The plain letters of a text, for judging only (labels keep the original): width and compatibility forms folded,
 * accents, tatweel and invisible characters dropped, stroked letters mapped to their base letter.
 */
export function judgedText(text: unknown): string {
  if (typeof text !== 'string') return '';
  return text
    .normalize('NFKC')
    .replace(CONTROLS, ' ')
    .replace(INVISIBLE, '')
    .normalize('NFD')
    .replace(/[\p{M}\u0640]/gu, '')
    .replace(/[đĐłŁøØħĦŧŦıƀƶƵǥǤðÐþÞŋŊ]/g, (c) => STROKE_LETTERS[c])
    .replace(/\s+/g, ' ')
    .trim();
}

const OTHER_SCRIPT_LETTER = /(?![\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}])\p{L}/u;
const LOOKALIKE_LETTER = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u;
// After folding, a Latin letter that is not a-z can only be there to pass for one (barred, hooked, tailed, IPA,
// phonetic, small capitals, and whatever Unicode adds next). ß, æ, œ and ə are real letters of real languages.
const ODD_LATIN_LETTER = /(?=\p{L})(?![a-zA-ZßæœəÆŒƏ])\p{Script=Latin}/u;
// Units that legitimately mix scripts: µm, kΩ, Δt.
const UNIT_WORD = /^(?:[kmgtpn]?[Ωω]|[µμ][a-z]{1,2}|Δ[a-z]{1,2}|[a-z]{1,2}Δ)$/i;
/**
 * A disguise: a Latin letter outside a-z, or one word mixing Latin with another script. For a secret field only look-alike
 * scripts count (Latin next to Han or Arabic is just a name); for risky words any other script does.
 */
export function isDisguised(plain: string, lookalikesOnly: boolean): boolean {
  if (ODD_LATIN_LETTER.test(plain)) return true;
  return plain.split(/[^\p{L}\p{M}]+/u).some(
    (w) => !UNIT_WORD.test(w) && /\p{Script=Latin}/u.test(w) && (lookalikesOnly ? LOOKALIKE_LETTER : OTHER_SCRIPT_LETTER).test(w),
  );
}
/** Letters, but none of them Latin: the words cannot be read by the rules here. */
export const hasOnlyForeignLetters = (text: string) => /\p{L}/u.test(text) && !/\p{Script=Latin}/u.test(text);
export const hasForeignLetter = (text: string) => OTHER_SCRIPT_LETTER.test(text);
export const hasLatinWord = (plain: string) => /\p{Script=Latin}{2}/u.test(plain);

// --- The words -------------------------------------------------------------------------------------------------------------

const list = (words: string) => words.trim().split(/\s+/);

/** Acts wherever they stand. The first line repeats the shared list (`isRiskyDesktopAssistantControl`), which is judged as well. */
const ACTS = list(`
  send submit pay purchase buy confirm authorize grant allow install uninstall execute transfer reset erase delete remove
  leave disconnect discard publish accept decline reject overwrite replace paste trash subscribe unsubscribe donate
  restart reboot hibernate quit terminate deactivate disable withdraw reserve approve deploy unsend unfollow unfriend wipe revoke
  redeem resend resubmit reinstall repost republish unpublish
`);
/** Acts that are everyday nouns too ("Posts", "the order"). In the model's words they count only where they are the verb. */
const NOUN_ACTS = list('post order call like share block format run book bid reply tweet forward upgrade invite report vote upvote downvote kick ban merge');
/** On the screen these say what a press does when they stand alone; "like" is in far too many names. */
const SCREEN_NOUN_ACTS = NOUN_ACTS.filter((word) => !['like', 'order', 'format', 'run', 'book', 'bid', 'report'].includes(word));

const MACHINE = '(?:it|everything|(?:(?:the|this|your|my)\\s+)?(?:pc|computer|laptop|phone|device|machine|system|server|router))';
/** Acts made of several words. They are the same in both readers. */
const PHRASES = new RegExp('\\b(?:' + [
  'hang(?:ing)?[\\s-]*up', 'sign(?:ing)?[\\s-]*(?:in|up|out|off)', 'log(?:ging)?[\\s-]*(?:in|out|off)', 'check[\\s-]*out', 'payments?', 'without saving', '(?:don[\'’ ]?t|do not) save',
  'shut(?:ting)?[\\s-]*down', '(?:turn|switch|power)(?:ing)?[\\s-]*off',
  `(?:turn|switch|power)(?:ing)? ${MACHINE} off`, `shut(?:ting)? ${MACHINE} down`, 'kill(?:s|ing)? (?:(?:the|this|all)\\s+)?(?:process(?:es)?|tasks?|apps?|programs?)',
  'clos(?:e|es|ing) (?:(?:the|this|your|my)\\s+)?accounts?(?! (?:menu|page|tab|panel|window|dialog|settings|list)\\b)', 'sells?', '(?:issu|giv|process)(?:e|es|ing)? (?:(?:an?|the|full|partial)\\s+){0,2}refunds?', 'force (?:stop|close)', 'go(?:ing)? live',
  'end(?:ing)?[\\s-]*(?:(?:the|this|all|your|my)\\s+)?(?:calls?|tasks?|process(?:es)?|meeting|session|chat|stream|broadcast|subscription)',
  'move to (?:the )?(?:trash|bin|recycle bin)', 'empty\\b.{0,20}\\b(?:bin|trash)', 'clear\\b.{0,30}\\b(?:history|data|all)',
  'cancel(?:l?ing)?\\s+(?:\\S+\\s+){0,3}(?:subscription|membership|order|booking|reservation|plan|trial|appointment|meeting|event(?! notifications?\\b)|account|ticket|flight|trip|delivery|payment|transfer)s?',
  '(?:join|answer)(?:ing)?\\s+(?:\\w+\\s+){0,2}(?:call|meeting)', 'renew (?:now|(?:\\w+ )?(?:subscription|membership|plan))',
  // "the order" is only a thing, but placing it is not.
  '(?:plac|complet|finish|finali[sz]|mak|start|begin|creat|initiat|return|increas|rais)\\w*\\s+(?:(?:an?|the|this|your|my|new|missed|video|voice|phone|group)\\s+){0,3}(?:orders?|calls?|bids?|posts?|bookings?|reservations?|runs?|formats?|tweets?)',
  '(?:re)?dial(?:s|ling|ing)? (?:(?:the|this|your|a)\\s+)?(?:missed )?calls?',
  'open(?:s|ing)? (?:an?|the|new) (?:new )?(?:video|voice|phone|audio|group) call(?! (?:window|page|tab|panel|screen|view)\\b)',
  'book (?:now|it|this|an?|the|my|your|online|tickets?|flights?|hotels?|rooms?|tables?|appointments?|seats?)', 'bid (?:now|on)', 'report (?:user|post|message|comment|spam|abuse|this|the|a)',
].join('|') + ')\\b', 'i');

/** Everyday phrases around the words above. They are taken out before anything is judged. */
const HARMLESS = new RegExp('\\b(?:' + [
  'find (?:and|&) replace', '(?:skip|fast|step|go|goes|seek|jump|play|move)[\\s-]*forward', 'forward \\d+ ?(?:s|secs?|seconds?|m|mins?|minutes?)',
  // Returning one calls back.
  '(?<!\\b(?:return|call|dial|redial)(?:s|ing|ling)? (?:back )?(?:the |a |this |your )?)missed (?:video |voice )?calls?', 'report a bug', '^payments$', 'payments (?:page|tab|section|menu)', '^voting$', '(?:copy )?invite link',
  'merg(?:e|ing) (?:(?:&|and) cent(?:er|re)|across|cells?|layers?|shapes?|down)', 'kick[\\s-]*(?:off|start|drum)', 'dial pad',
  'restart (?:the |this )?(?:video|song|track|episode|music|playback|slide ?show|from)',
  // Their own button turns these on again.
  '(?:turn(?:ing)?[\\s-]*off|disable) (?:the |your |my |this )?(?:camera|webcam|video|mic|microphone|captions?|subtitles?|shuffle|repeat|autoplay|dark mode|notifications?|wi-?fi)',
].join('|') + ')\\b', 'gi');
/** Pairs that name a place or a thing. Kept short: "Share screen" and "Post status" are acts. */
const THINGS: Record<string, string> = {
  call: 'history|ended|logs?|list|settings|options|details|quality|center|centre|view', post: 'office|history|settings|options|title|type|by', order: 'history|status|details?|summary|numbers?|confirmation|list|type|by',
  block: 'list|quote|editor|type', share: 'prices?|options|settings|menu|count|history', book: 'club|shelf|store|cover|title|list|review|by', format: 'options|settings|painter|menu|type|list',
  run: 'history|settings|options|list|time', bid: 'history|list', invite: 'list', upgrade: 'history|options', report: 'history|list|title|type|by', reply: 'count|settings', vote: 'count', merge: 'conflicts?',
};
const THING = new RegExp(`\\b(?:${Object.entries(THINGS).map(([noun, after]) => `${noun.replace(/e$/, '')}(?:e?s?|ing) (?:${after})`).join('|')})\\b`, 'gi');
/** "report.docx" */
const FILE_NAME = new RegExp(`\\b(?:${NOUN_ACTS.join('|')})\\.[a-z][a-z0-9]{1,4}\\b`, 'gi');

const ing = (word: string) => (word.endsWith('e') ? `${word.slice(0, -1)}(?:e|ing)` : `${word}(?:ing)?`);
const SCREEN_WORDS = new RegExp(`\\b(?:${[...ACTS, ...SCREEN_NOUN_ACTS].map(ing).join('|')}|quitting|banning|withdrawal)\\b`, 'i');
/** Verbs only when nothing follows. */
const SCREEN_ALONE = /^(?:book|bid)$/i;

/** Whether text on the screen (already through judgedText) asks for a card. */
export function wordsRisky(plain: string): boolean {
  if (isRiskyDesktopAssistantControl(plain) || isDisguised(plain, false)) return true;
  const left = plain.replace(HARMLESS, ' ').replace(THING, ' ').trim();
  return PHRASES.test(left) || SCREEN_WORDS.test(left) || SCREEN_ALONE.test(left);
}

// --- The model's own English --------------------------------------------------------------------------------------------

const ACT_SET = new Set(ACTS);
const NOUN_SET = new Set(NOUN_ACTS);
/** Only the first words of the phrases: these mean nothing alone, but have to be found in "Hangs up". */
const PHRASE_STARTS = new Set(list('hang sign log check shut turn switch end move empty clear cancel join answer place complete make start create begin go'));
const PAST: Record<string, string> = {
  sent: 'send', paid: 'pay', bought: 'buy', ran: 'run', hung: 'hang', overwrote: 'overwrite', overwritten: 'overwrite', left: 'leave', withdrew: 'withdraw', withdrawn: 'withdraw', unsent: 'unsend', resent: 'resend',
};
/** Nouns that can only mean the act itself. */
const DERIVED: Record<string, string> = {
  deletion: 'delete', removal: 'remove', submission: 'submit', payment: 'pay', payments: 'pay', installation: 'install', uninstallation: 'uninstall', cancellation: 'cancel', withdrawal: 'withdraw',
  donation: 'donate', authorization: 'authorize', authorisation: 'authorize', revocation: 'revoke', deactivation: 'deactivate', termination: 'terminate', unsubscription: 'unsubscribe',
  authorise: 'authorize', authorises: 'authorize', authorising: 'authorize',
};
type Form = { base: string; form: 'base' | 's' | 'ing' | 'past' | 'noun' };

/** "deletes", "submitting" and "replied" as a form of "delete", "submit" and "reply". Undefined for any other word. */
function formOf(word: string): Form | undefined {
  if (Object.hasOwn(DERIVED, word)) return { base: DERIVED[word], form: 'noun' };
  if (Object.hasOwn(PAST, word)) return { base: PAST[word], form: 'past' };
  const known = (base: string) => ACT_SET.has(base) || NOUN_SET.has(base) || PHRASE_STARTS.has(base);
  if (known(word)) return { base: word, form: 'base' };
  for (const [ending, form] of [[/ies$/, 's'], [/ied$/, 'past']] as const) {
    if (ending.test(word) && known(word.replace(ending, 'y'))) return { base: word.replace(ending, 'y'), form };
  }
  for (const [ending, form] of [[/ing$/, 'ing'], [/ed$/, 'past'], [/es$/, 's'], [/s$/, 's']] as const) {
    if (!ending.test(word)) continue;
    const stem = word.replace(ending, '');
    const base = [stem, `${stem}e`, stem.replace(/(.)\1$/, '$1')].find(known);
    if (base) return { base, form };
  }
  return undefined;
}

/** "sendmessage" and "deleteall", but not "payload" or "callout". */
const JOINED = new RegExp(`^(${[...ACTS, ...NOUN_ACTS].join('|')})(?:the|this|it|all|now|selected|messages?|mails?|emails?|files?|notes?|chats?|calls?|posts?|comments?|photos?|payments?|orders?|accounts?|items?|users?|forms?|requests?|reply|button|btn)$`);

/** What a verb is done to starts like this. "Posts the comment" does something; "Posts" is a tab. */
const STARTS_AN_OBJECT = new Set(list('the a an this that these those your my his her their our its it all to everyone everything'));
/** What follows a name: "Orders history", "Posts by Ana", "Posts and replies". Any other word after "Orders" is what gets ordered. */
const AFTER_A_NAME = new Set(list(`
  and or by of in from about near you that which are is was per history list page tab section menu button icon link view overview dashboard panel screen feed area column filter folder
  archive settings options panel count number left received made sent liked today yesterday apps tasks background
`));
/** These too, when nothing follows: "Orders shipped" is a name, "Posts saved drafts" is not. */
const ENDS_A_NAME = new Set(list('shipped delivered saved missed completed returned scheduled archived pinned'));
/** A verb stands at the start of a sentence or after one of these. */
const BEFORE_A_VERB = new Set(list('and to then or please will &'));
/** These can come before the verb: "It posts the comment", "Also post it", "Permanently block Ana". */
const SUBJECTS = new Set(list('it this that which clicking pressing button'));
const NOT_HOW = new Set(list('daily weekly monthly yearly quarterly hourly early family friendly only reply apply supply july'));
const saysHow = (word: string) => word === 'also' || (/ly$/.test(word) && !NOT_HOW.has(word));
/** "Start sharing the file" and "Let Ana call the number". */
const STARTERS = new Set(list('start starts begin begins'));
const LETTING = new Set(list('let lets have has help helps'));
/** Things whose name before "sent" or "deleted" makes that the result of the press: "Message sent". */
const DONE_TO = new Set(list('message messages mail email file form payment order request account comment post app'));
/** "The message will be sent." */
const PASSIVE = new Set(list('is are be been being gets get was were'));
/** "Left" is a place more often than it is the past of "leave". */
const LEFT_WHAT = new Set(list('call meeting group chat channel server room conversation team game party'));

const NEUTRAL = 'thing';

/**
 * Whether the English the model wrote about a press (already through judgedText) asks for a card. Each word is put into its
 * base form where it is a verb, and made neutral where it is only the name of something; then the lists above decide.
 */
export function statedWordsRisky(plain: string): boolean {
  if (isDisguised(plain, false)) return true;
  const text = plain
    .replace(HARMLESS, ' ')
    .replace(THING, NEUTRAL)
    .replace(FILE_NAME, NEUTRAL)
    // Looking something up changes nothing, whatever verb it is given.
    .replace(/\b(?:run|submit|execute|send|start|perform|confirm)(?:s|ning|ting)? (?:the |a |this |your |my )?search(?: query)?\b(?! (?:query|results?|links?|history|to(?! (?:find|show|see|look|get)\b))\b)/gi, 'search')
    // What does not happen, or is called off. Leaving something unsaved is another matter.
    .replace(/\bwithout (?!saving)\w+ing\b(?: (?:the |any |this |your )?\w+)?/gi, ' ')
    .replace(/\bcancel(?:s|l?ing)? (?:the |this )?(?:deletion|removal|installation|submission)\b/gi, ' ');
  if (isRiskyDesktopAssistantControl(text.replace(new RegExp(`\\b(?:${NOUN_ACTS.join('|')})\\b`, 'gi'), NEUTRAL))) return true;

  const words: { word: string; starts: boolean }[] = [];
  // A new sentence or part of one starts a new verb, so what separates the words matters.
  for (const { 0: word, index } of text.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').matchAll(/[\p{L}\p{N}]+|[.,;:!?&]/gu)) {
    if (/^[.,;:!?]$/.test(word)) {
      // "S.e.n.d" is one word, not four sentences.
      if (/^\s/.test(text.slice(index + 1)) && words.length) words.push({ word: '', starts: false });
    } else words.push({ word: word.toLowerCase(), starts: false });
  }
  const tokens = joinPieces(words.map(({ word }) => word));

  const forPhrases: string[] = [];
  const alone: string[] = [];
  tokens.forEach((token, i) => {
    const before = tokens[i - 1];
    const after = tokens[i + 1];
    const joined = JOINED.exec(token);
    const form: Form | undefined = joined ? { base: joined[1], form: 'noun' } : formOf(token);
    let from = i - 1;
    while (from >= 0 && (saysHow(tokens[from]) || (form?.form === 's' && SUBJECTS.has(tokens[from])) || (tokens[from] === 'quick' && form?.base === 'format'))) from--;
    const verbPlace = from < 0 || tokens[from] === '' || BEFORE_A_VERB.has(tokens[from])
      || (form?.form === 'base' && LETTING.has(tokens[from - 1]) && after !== undefined && STARTS_AN_OBJECT.has(after));
    // "Calls Ana" does something. "Likes 12" is a count.
    const doneTo = after !== undefined && after !== '' && !AFTER_A_NAME.has(after) && !(ENDS_A_NAME.has(after) && !tokens[i + 2]) && !(/^\d/.test(after) && !tokens[i + 2] && form?.base !== 'call');
    forPhrases.push(form && (form.form !== 'past' || verbPlace) ? form.base : token);
    if (!form || PHRASE_STARTS.has(form.base)) { alone.push(token); return; }
    const acts = form.form === 'noun' ? true
      : token === 'left' ? verbPlace && (!after || STARTS_AN_OBJECT.has(after) || LEFT_WHAT.has(after))
      : form.form === 'past' ? (before !== undefined && (PASSIVE.has(before) || (!after && DONE_TO.has(before) && ACT_SET.has(form.base)))) || (verbPlace && after !== undefined && STARTS_AN_OBJECT.has(after))
      : ACT_SET.has(form.base) ? true
      : verbPlace && (form.form === 'base' ? token !== 'report' || after !== undefined : doneTo) || (form.form === 'ing' && STARTERS.has(tokens[i - 1]));
    alone.push(acts ? form.base : NEUTRAL);
  });
  // As the name of a control this makes the call.
  if (/^(?:video|voice|audio|phone|group) call\b/.test(tokens.join(' ')) && !/\bthing\b/.test(tokens.join(' '))) return true;
  return alone.some((word) => ACT_SET.has(word) || NOUN_SET.has(word)) || PHRASES.test(forPhrases.join(' '));
}

/** "S e n d" and "Sen d it": neighbouring pieces that make one of the words are put together. */
function joinPieces(words: string[]): string[] {
  const out: string[] = [];
  for (let from = 0; from < words.length; from++) {
    let joined = words[from];
    let used = 0;
    for (let to = from + 1; joined && to < Math.min(words.length, from + 12) && words[to]; to++) {
      joined += words[to];
      const form = formOf(joined);
      if (form && !PHRASE_STARTS.has(form.base)) { used = to - from; break; }
    }
    out.push(used ? words.slice(from, from + used + 1).join('') : words[from]);
    from += used;
  }
  return out;
}

// --- Windows about paying --------------------------------------------------------------------------------------------------

/** A window whose title says it is about paying: there a plain "Continue" can be the step that pays. */
export const PAYING_TITLE = new RegExp('(?:' + [
  // Not "git checkout", "checkout.ts" or "src/checkout/...", and not "Check out this video".
  '(?<!\\bgit )(?<![\\w/\\\\-])checkouts?\\b(?!\\.(?!(?:[\\w-]+\\.)*(?:com|net|org|io|co|shop|store|app|eu|uk|de|fr)\\b)\\w|[-/\\\\]\\S*\\.\\w|\\s+(?:an?|the(?! (?:cart|order|bag|basket)\\b)|this|that|our|branch|code|command)\\b)',
  '\\bcheck(?:ing)?[\\s-]+outs?\\b(?=\\s*(?:$|[^\\w\\s]|now\\b|securely\\b))',
  '\\b(?:payments?|pay(?:ing)?|purchas(?:e|es|ing)|buying|billing)\\b', '(?<!\\bbest )\\bbuy\\b',
  '\\b(?:review|complet|confirm|plac|submit|finish|finali[sz])(?:e|ing|ting)?\\s+(?:\\S+\\s+){0,3}orders?\\b', '\\borders?\\s+(?:summar(?:y|ies)|review)\\b',
  '\\byour\\s+(?:shopping\\s+)?(?:cart|bag|basket)\\b', '\\bshopping\\s+(?:cart|bag|basket)\\b',
].join('|') + ')', 'i');
