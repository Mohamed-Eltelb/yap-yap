import { expect, it } from 'vitest';
import { hudWindowOptions } from '../../electron/hudWindow';

it('lets a Mac HUD click reach the button without focusing Yap Yap', () => {
  expect(hudWindowOptions('darwin')).toMatchObject({
    focusable: false,
    acceptFirstMouse: true,
    type: 'panel',
  });
});

it('keeps the HUD unfocusable on other platforms', () => {
  expect(hudWindowOptions('win32')).toMatchObject({ focusable: false, acceptFirstMouse: true });
  expect(hudWindowOptions('linux').type).toBeUndefined();
});
