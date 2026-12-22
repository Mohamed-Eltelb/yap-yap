import { expect, it } from 'vitest';
import { isNoise } from '../utils/desktopAssistantEars';

it('takes sounds that are written down for no words', () => {
  for (const words of ['', ' ', '[BLANK_AUDIO]', '(music)', '♪ ♪', '*coughs*', '[موسيقى]', '(laughs) ...']) expect(isNoise(words), words).toBe(true);
  for (const words of ['stop', '(music) stop', 'لا', '2', '[music] not that one', 'f(x) is wrong']) expect(isNoise(words), words).toBe(false);
});
