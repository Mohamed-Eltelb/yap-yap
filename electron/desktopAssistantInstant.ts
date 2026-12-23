// What the user can say that needs no AI: scrolling, tabs, going back, zooming. Only a whole phrase counts, so
// "scroll down and open the second one" or "how do I scroll down?" goes to the model as always.

/** `notches` of the mouse wheel, or a page of the window. */
export type InstantOrder =
  | { do: 'scroll'; direction: 'up' | 'down'; notches: number | 'page' }
  /** Only in the apps where these keys mean this. */
  | { do: 'keys'; combo: string; in: 'browser' | 'tabs' };

/** What was done at once last, so that "again" means something. */
export type InstantBefore = { order: InstantOrder; at: number };
export const INSTANT_AGAIN_MS = 15_000;

const SOME = 5;
const LITTLE = 2;
const LOTS = 15;
/** As far as it goes in any page that ends. */
const ALL = 600;

const keys = (combo: string, where: 'browser' | 'tabs' = 'browser'): InstantOrder => ({ do: 'keys', combo, in: where });
const scroll = (direction: 'up' | 'down', notches: number | 'page'): InstantOrder => ({ do: 'scroll', direction, notches });

function plainWords(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'").replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[.!،,…]+(?=\s|$)/g, '').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:please|ok|okay|now|just|can you|could you|من فضلك|لو سمحت|ممكن|طب|طيب|يلا)\s+)+/, '')
    .replace(/(?:\s+(?:please|now|for me|من فضلك|لو سمحت|دلوقتي|بقي))+$/, '');
}

const PAGE = "(?: (?:the|this) (?:page|screen|window|website|list))?";
const RULES: [RegExp, InstantOrder | ((found: RegExpExecArray) => InstantOrder)][] = [
  // “Go up” alone also means the folder above, and “move down” can be about what is selected.
  [new RegExp(`^scroll (up|down)${PAGE}(?: (?:some )?more| again)?$|^scroll${PAGE} (up|down)$|^go (down)$`), (m) => scroll((m[1] ?? m[2] ?? m[3]) as 'up', SOME)],
  [/^(?:scroll|go) (up|down) (?:just )?(?:a (?:little|tiny)(?: bit)?|a bit|slightly)(?: more)?$/, (m) => scroll(m[1] as 'up', LITTLE)],
  [/^scroll (?:just )?a (?:little|bit|little bit) (?:more )?(up|down)$/, (m) => scroll(m[1] as 'up', LITTLE)],
  [/^(?:scroll|go) (up|down) (?:a lot|much more|way more)$/, (m) => scroll(m[1] as 'up', LOTS)],
  [/^(?:page (up|down)|(?:scroll|go) (up|down) (?:a|one) (?:full |whole )?(?:page|screen))$/, (m) => scroll((m[1] ?? m[2]) as 'up', 'page')],
  [/^(?:scroll|go|jump|move)(?: (?:up|down|all the way))* to the (?:very )?(top|bottom|start|end)(?: of (?:the|this) (?:page|list|document))?$/, (m) => scroll(/top|start/.test(m[1]) ? 'up' : 'down', ALL)],
  [/^scroll all the way (up|down)$/, (m) => scroll(m[1] as 'up', ALL)],
  [/^(?:(?:go|switch|move) to )?(?:the )?next tab$/, keys('ctrl+tab', 'tabs')],
  [/^(?:(?:go|switch|move) (?:back )?to )?(?:the )?previous tab$/, keys('ctrl+shift+tab', 'tabs')],
  [/^(?:open )?(?:a )?new tab$/, keys('ctrl+t', 'tabs')],
  [/^close (?:the |this )?(?:current )?tab$/, keys('ctrl+w', 'tabs')],
  [/^(?:(?:go|turn|get|head|take me|bring me) )?back(?: (?:a|one) (?:page|step)| to the (?:previous|last) (?:page|screen))?$|^(?:go to )?(?:the )?previous (?:page|screen)$/, keys('alt+left', 'tabs')],
  [/^go forward(?: (?:a|one) page)?$/, keys('alt+right', 'tabs')],
  [/^(?:refresh|reload)(?: (?:the|this) (?:page|tab|website|site))?$/, keys('f5')],
  [/^zoom in(?: (?:a (?:little|bit|little bit)|more))?$/, keys('ctrl+plus')],
  [/^zoom out(?: (?:a (?:little|bit|little bit)|more))?$/, keys('ctrl+minus')],
  [/^reset (?:the )?zoom$/, keys('ctrl+0')],

  [/^(?:انزل|نزل) (?:شويه|حبه|سنه)(?: (?:تحت|لتحت))?$|^(?:انزل|نزل) (?:تحت|لتحت) (?:شويه|حبه|سنه)$/, scroll('down', LITTLE)],
  [/^(?:اطلع|طلع) (?:شويه|حبه|سنه) (?:فوق|لفوق)$|^(?:اطلع|طلع) (?:فوق|لفوق) (?:شويه|حبه|سنه)$/, scroll('up', LITTLE)],
  [/^(?:انزل|نزل) (?:خالص|لاخر الصفحه|اخر الصفحه|(?:تحت|لتحت) خالص)$/, scroll('down', ALL)],
  [/^(?:اطلع|طلع) (?:لاول الصفحه|اول الصفحه|(?:فوق|لفوق) خالص)$/, scroll('up', ALL)],
  [/^انزل$|^(?:انزل|نزل) (?:تحت|لتحت|الصفحه|كمان|بالصفحه)(?: كمان)?$|^(?:سكرول|اسكرول) (?:داون|تحت|لتحت)$|^مرر (?:لاسفل|للاسفل)$/, scroll('down', SOME)],
  [/^(?:اطلع|طلع) (?:فوق|لفوق|بالصفحه)(?: كمان)?$|^(?:سكرول|اسكرول) (?:اب|فوق|لفوق)$|^مرر (?:لاعلي|للاعلي)$|^ارفع الصفحه$/, scroll('up', SOME)],
  [/^(?:(?:افتح|هات|روح) )?(?:ال)?(?:تاب|تابه|علامه التبويب) (?:اللي بعد(?:ه|ها|يه|يها)|الجاي(?:ه)?|التالي(?:ه)?)$/, keys('ctrl+tab', 'tabs')],
  [/^(?:(?:افتح|هات|روح|ارجع) )?(?:ال|لل)?(?:تاب|تابه|علامه التبويب) (?:اللي قبل(?:ه|ها|يه|يها)|اللي فات(?:ت)?|السابق(?:ه)?)$/, keys('ctrl+shift+tab', 'tabs')],
  [/^(?:افتح |اعمل )?(?:تاب جديد|تابه جديده)$/, keys('ctrl+t', 'tabs')],
  [/^(?:اقفل|سكر) (?:ال)(?:تاب|تابه)(?: (?:ده|دي))?$/, keys('ctrl+w', 'tabs')],
  [/^ارجع(?: ورا| لورا| للصفحه اللي (?:فاتت|قبلها)| للصفحه السابقه)?$/, keys('alt+left', 'tabs')],
  [/^روح (?:قدام|لقدام)$/, keys('alt+right', 'tabs')],
  [/^(?:اعمل )?(?:ريفريش|ريفرش)(?: للصفحه)?$|^(?:اعمل )?تحديث (?:ل|ال|لل)صفحه$|^حدث الصفحه$/, keys('f5')],
  [/^كبر الصفحه(?: شويه)?$|^(?:اعمل )?زوم ان$/, keys('ctrl+plus')],
  [/^صغر الصفحه(?: شويه)?$|^(?:اعمل )?زوم اوت$/, keys('ctrl+minus')],
];
const AGAIN = /^(?:again|once more|one more time|more|keep (?:going|scrolling)|scroll more|another one|كمان|تاني|كمان مره|مره كمان|كمل)$/;
const A_BIT_MORE = /^(?:(?:just )?a (?:little|bit|little bit|tiny bit) more|كمان شويه|شويه كمان|كمان حبه|حبه كمان)$/;

/** Whether these words ask for one step back and nothing else. */
export const asksBack = (text: string): boolean => {
  const order = instantOrder(text, undefined, 0);
  return order?.do === 'keys' && order.combo === 'alt+left';
};

/** The order that these words are, all of them. Undefined for anything else. */
export function instantOrder(text: string, before: InstantBefore | undefined, now: number): InstantOrder | undefined {
  // A question wants an answer. "Can you scroll down?" is none.
  const words = plainWords(text.replace(/[?؟]\s*$/, ''));
  if (!words || words.length > 60) return undefined;
  const last = before && now - before.at <= INSTANT_AGAIN_MS && !(before.order.do === 'keys' && ['ctrl+w', 'ctrl+t', 'ctrl+0', 'f5'].includes(before.order.combo)) ? before.order : undefined;
  if (last && AGAIN.test(words)) return last;
  if (last && A_BIT_MORE.test(words)) return last.do === 'scroll' ? { ...last, notches: LITTLE } : last;
  for (const [rule, order] of RULES) {
    const found = rule.exec(words);
    if (found) return typeof order === 'function' ? order(found) : order;
  }
  return undefined;
}
