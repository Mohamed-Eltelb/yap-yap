import { describe, expect, it } from 'vitest';
import { boundDesktopAssistantAnswer, desktopAssistantAnswerBudget, withoutDesktopAssistantEcho } from '../utils/desktopAssistantAnswer';

describe('short voice assistant answers', () => {
  it('keeps normal brief answers intact', () => {
    const budget = desktopAssistantAnswerBudget('What won the awards?');
    expect(budget).toEqual({ words: 30, characters: 220 });
    expect(boundDesktopAssistantAnswer('It won the best game award.', budget, true))
      .toBe('It won the best game award.');
  });

  it('caps both streamed and final answers, with ellipsis only in the final answer', () => {
    const budget = desktopAssistantAnswerBudget('What is AM4?');
    const answer = Array.from({length: 50}, () => 'word').join(' ');
    const preview = boundDesktopAssistantAnswer(answer, budget, false);
    expect(preview.split(' ')).toHaveLength(30);
    expect(preview).not.toContain('…');
    expect(boundDesktopAssistantAnswer(answer, budget, true)).toBe(preview + '…');
    expect(Array.from(boundDesktopAssistantAnswer('字'.repeat(320), budget, true))).toHaveLength(220);
  });

  it('suppresses the literal spoken question in a partial or final model echo', () => {
    const q = 'Is there a release today?';
    expect(withoutDesktopAssistantEcho('Question: Is there a', q, false)).toBe('');
    expect(withoutDesktopAssistantEcho(q, q, true)).toBe('');
    expect(withoutDesktopAssistantEcho(q + '\nNo official release today.', q, true)).toBe('No official release today.');
    expect(withoutDesktopAssistantEcho('No official release today.', q, false)).toBe('No official release today.');
  });

  it('makes room for detail only when the user requests it', () => {
    expect(desktopAssistantAnswerBudget('Explain it in detail.')).toEqual({ words: 100, characters: 680 });
    expect(desktopAssistantAnswerBudget('اشرح بالتفصيل')).toEqual({ words: 100, characters: 680 });
  });
});
