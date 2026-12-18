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

describe('Markdown in assistant answers', () => {
  const budget = { words: 200, characters: 1_500 };
  it('shows a list the model wrote in Markdown as plain text', () => {
    expect(boundDesktopAssistantAnswer([
      '## Channels',
      'Firefox offers several release channels besides the **Rapid** release:',
      '',
      '- **ESR (Extended Support Release)** – longer security updates.',
      '* **Beta** – next version in testing.',
      'See [Mozilla](https://www.mozilla.org/firefox/channel/) or run `Get-Date`.',
    ].join('\n'), budget, true)).toBe([
      'Channels',
      'Firefox offers several release channels besides the Rapid release:',
      '',
      '- ESR (Extended Support Release) – longer security updates.',
      '- Beta – next version in testing.',
      'See Mozilla (https://www.mozilla.org/firefox/channel/) or run Get-Date.',
    ].join('\n'));
  });

  it('leaves single asterisks and underscores in paths and wildcards alone', () => {
    expect(boundDesktopAssistantAnswer('Delete *.log files in C:\\my_logs\\old_files.', budget, true)).toBe('Delete *.log files in C:\\my_logs\\old_files.');
  });
});

it('gives a list answer room to finish instead of cutting an item partway', () => {
  const item = (name: string) => `- ${name} – ${'a preview build with its own schedule and purpose '.repeat(2).trim()}.`;
  const list = ['Firefox comes in several release channels:', item('Standard'), item('ESR'), item('Beta'), item('Nightly')].join('\n');
  expect(list.split(/\s+/).length).toBeGreaterThan(65);
  expect(boundDesktopAssistantAnswer(list, desktopAssistantAnswerBudget('What channels are there?'), true)).toBe(list);
});
