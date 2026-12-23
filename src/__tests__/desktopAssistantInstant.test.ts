import { describe, expect, it } from 'vitest';
import { INSTANT_AGAIN_MS, instantOrder } from '../../electron/desktopAssistantInstant';

const order = (text: string) => instantOrder(text, undefined, 0);
const scroll = (direction: 'up' | 'down', notches: number | 'page') => ({ do: 'scroll', direction, notches });

describe('plain orders', () => {
  it.each([
    ['Scroll down.', scroll('down', 5)], ['Please scroll up a little', scroll('up', 2)], ['Can you scroll down?', scroll('down', 5)], ['scroll the page down', scroll('down', 5)],
    ['scroll down a lot', scroll('down', 15)], ['page down', scroll('down', 'page')], ['Scroll to the bottom of the page.', scroll('down', 600)], ['go back to the top', undefined], ['scroll all the way up', scroll('up', 600)],
    ['انزل تحت', scroll('down', 5)], ['انزل شوية', scroll('down', 2)], ['اطلع فوق شوية', scroll('up', 2)], ['اطلع لأول الصفحة', scroll('up', 600)], ['لو سمحت انزل تحت.', scroll('down', 5)], ['مرّر لأسفل', scroll('down', 5)],
  ])('%s', (text, wanted) => expect(order(text)).toEqual(wanted));

  it.each([
    ['Next tab.', 'ctrl+tab'], ['go to the previous tab', 'ctrl+shift+tab'], ['open a new tab', 'ctrl+t'], ['close this tab', 'ctrl+w'], ['Go back', 'alt+left'], ['turn back', 'alt+left'], ['Take me back please', 'alt+left'], ['go back one step', 'alt+left'], ['refresh the page', 'f5'], ['zoom in', 'ctrl+plus'],
    ['التاب اللي بعده', 'ctrl+tab'], ['ارجع للتاب اللي قبله', 'ctrl+shift+tab'], ['افتح تاب جديد', 'ctrl+t'], ['اقفل التاب ده', 'ctrl+w'], ['ارجع ورا', 'alt+left'], ['اعمل ريفريش للصفحة', 'f5'],
  ])('%s', (text, combo) => expect(order(text)).toMatchObject({ do: 'keys', combo }));

  it.each(['How do I scroll down?', 'scroll down and open the second one', 'go up', 'move down', 'go back to the email', 'close all tabs', 'close the YouTube tab', 'open a new tab and search for cats', "don't scroll down",
    'last tab', 'again', 'more', 'كمان', 'mute', 'undo', 'انزل الملف', 'نزل التطبيق', 'ارجع للشغل', 'تحديث', 'refresh the list of my apps', ''])('leaves “%s” to the AI', (text) => expect(order(text)).toBeUndefined());

  it('repeats the last one, for a short while', () => {
    const before = { order: order('scroll down a lot')!, at: 1000 };
    expect(instantOrder('Again!', before, 2000)).toEqual(before.order);
    expect(instantOrder('كمان', before, 2000)).toEqual(before.order);
    expect(instantOrder('a little more', before, 2000)).toEqual(scroll('down', 2));
    expect(instantOrder('again', before, 1001 + INSTANT_AGAIN_MS)).toBeUndefined();
    // "More" after closing a tab must not close another one.
    expect(instantOrder('more', { order: order('close this tab')!, at: 1000 }, 2000)).toBeUndefined();
  });
});
