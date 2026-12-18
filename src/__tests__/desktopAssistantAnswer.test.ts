import { describe, expect, it } from 'vitest';
import { boundDesktopAssistantAnswer, desktopAssistantAnswerBudget, withoutDesktopAssistantEcho } from '../utils/desktopAssistantAnswer';

describe('short voice assistant answers', () => {
  it('keeps normal brief answers intact', () => {
    const budget = desktopAssistantAnswerBudget('What won the awards?');
    expect(budget).toEqual({ words: 150, characters: 1_200 });
    expect(boundDesktopAssistantAnswer('It won the best game award.', budget, true))
      .toBe('It won the best game award.');
  });

  it('caps both streamed and final answers, with ellipsis only in the final answer', () => {
    const budget = desktopAssistantAnswerBudget('What is AM4?');
    const answer = Array.from({length: 180}, () => 'word').join(' ');
    const preview = boundDesktopAssistantAnswer(answer, budget, false);
    expect(preview.split(' ')).toHaveLength(150);
    expect(preview).not.toContain('…');
    expect(boundDesktopAssistantAnswer(answer, budget, true)).toBe(preview + '…');
    expect(boundDesktopAssistantAnswer('字'.repeat(1_300), budget, true)).toHaveLength(1_200);
    expect(boundDesktopAssistantAnswer('🌕'.repeat(1_300), budget, false)).toHaveLength(1_200);
  });

  it('suppresses the literal spoken question in a partial or final model echo', () => {
    const q = 'Is there a release today?';
    expect(withoutDesktopAssistantEcho('Question: Is there a', q, false)).toBe('');
    expect(withoutDesktopAssistantEcho(q, q, true)).toBe('');
    expect(withoutDesktopAssistantEcho(q + '\nNo official release today.', q, true)).toBe('No official release today.');
    expect(withoutDesktopAssistantEcho('No official release today.', q, false)).toBe('No official release today.');
  });

  it('makes room for detail only when the user requests it', () => {
    expect(desktopAssistantAnswerBudget('Explain it in detail.')).toEqual({ words: 300, characters: 2_400 });
    expect(desktopAssistantAnswerBudget('اشرح بالتفصيل')).toEqual({ words: 300, characters: 2_400 });
  });
});

describe('Markdown in assistant answers', () => {
  const budget = { words: 200, characters: 1_500 };
  it('shows streamed text the model wrote in Markdown as plain text', () => {
    expect(boundDesktopAssistantAnswer([
      '## Channels',
      'Firefox offers several release channels besides the **Rapid** release:',
      '',
      '- **ESR (Extended Support Release)** – longer security updates.',
      '* **Beta** – next version in testing.',
      'See [Mozilla](https://www.mozilla.org/firefox/channel/) or run `Get-Date`.',
    ].join('\n'), budget, false)).toBe([
      'Channels',
      'Firefox offers several release channels besides the Rapid release:',
      '',
      '- ESR (Extended Support Release) – longer security updates.',
      '- Beta – next version in testing.',
      'See Mozilla (https://www.mozilla.org/firefox/channel/) or run Get-Date.',
    ].join('\n'));
  });

  it('leaves single asterisks and underscores in paths and wildcards alone', () => {
    expect(boundDesktopAssistantAnswer('Delete *.log files in C:\\my_logs\\old_files.', budget, false)).toBe('Delete *.log files in C:\\my_logs\\old_files.');
  });
});

it('gives a list answer room to finish instead of cutting an item partway', () => {
  const item = (name: string) => `- ${name} – ${'a preview build with its own schedule and purpose '.repeat(5).trim()}.`;
  const list = ['Firefox comes in several release channels:', item('Standard'), item('ESR'), item('Beta'), item('Nightly')].join('\n');
  expect(list.split(/\s+/).length).toBeGreaterThan(150);
  expect(boundDesktopAssistantAnswer(list, desktopAssistantAnswerBudget('What channels are there?'), true)).toBe(list);
});
