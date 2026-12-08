import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProviders } from '../services/providers/catalog';
import { transformSelectedText } from '../services/providers/engine';
import { sanitizeLoadedState } from '../services/storage';

afterEach(() => vi.unstubAllGlobals());

describe('Transforms', () => {
  it('adds the built-in presets to older stores', () => {
    const { settings } = sanitizeLoadedState({ history: [] });
    expect(settings.transforms.map(({ name }) => name)).toEqual(['Polish', 'Prompt Engineer']);
    expect(settings.transformPickerShortcut).toEqual(['Ctrl', 'Shift', 'F9']);
  });

  it.each([
    ['openai', { choices: [{ finish_reason: 'length', message: { content: 'Partial rewrite' } }] }],
    ['anthropic', { stop_reason: 'max_tokens', content: [{ text: 'Partial rewrite' }] }],
    ['gemini', { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'Partial rewrite' }] } }] }],
  ] as const)('rejects an incomplete rewrite returned by %s', async (id, reply) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(reply)));
    await expect(transformSelectedText(createDefaultProviders()[id], 'Make this clearer.', 'A rough draft.'))
      .rejects.toThrow('output limit');
  });
});
