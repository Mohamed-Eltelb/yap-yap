import { describe, expect, it } from 'vitest';
import { boundDesktopAssistantAnswer, desktopAssistantAnswerBudget, withoutDesktopAssistantEcho } from '../utils/desktopAssistantAnswer';

describe('short voice assistant answers', () => {
  it('keeps normal brief answers intact', () => {
    const budget = desktopAssistantAnswerBudget('What won the awards?');
    expect(budget).toEqual({ words: 65, characters: 560 });
    expect(boundDesktopAssistantAnswer('It won the best game award.', budget, true))
      .toBe('It won the best game award.');
  });

  it('caps both streamed and final answers, with ellipsis only in the final answer', () => {
    const budget = desktopAssistantAnswerBudget('What is AM4?');
    const answer = Array.from({length: 80}, () => 'word').join(' ');
    const preview = boundDesktopAssistantAnswer(answer, budget, false);
    expect(preview.split(' ')).toHaveLength(65);
    expect(preview).not.toContain('…');
    expect(boundDesktopAssistantAnswer(answer, budget, true)).toBe(preview + '…');
    expect(boundDesktopAssistantAnswer('字'.repeat(640), budget, true)).toHaveLength(560);
    expect(boundDesktopAssistantAnswer('🌕'.repeat(640), budget, false)).toHaveLength(560);
  });

  it('suppresses the literal spoken question in a partial or final model echo', () => {
    const q = 'Is there a release today?';
    expect(withoutDesktopAssistantEcho('Question: Is there a', q, false)).toBe('');
    expect(withoutDesktopAssistantEcho(q, q, true)).toBe('');
    expect(withoutDesktopAssistantEcho(q + '\nNo official release today.', q, true)).toBe('No official release today.');
    expect(withoutDesktopAssistantEcho('No official release today.', q, false)).toBe('No official release today.');
  });

  it('makes room for detail only when the user requests it', () => {
    expect(desktopAssistantAnswerBudget('Explain it in detail.')).toEqual({ words: 200, characters: 1500 });
    expect(desktopAssistantAnswerBudget('اشرح بالتفصيل')).toEqual({ words: 200, characters: 1500 });
  });
});
