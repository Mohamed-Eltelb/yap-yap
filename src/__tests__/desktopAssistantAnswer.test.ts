import { describe, expect, it } from 'vitest';
import { boundDesktopAssistantAnswer, desktopAssistantAppCoversRequest, DESKTOP_ASSISTANT_ANSWER_LIMIT, withoutDesktopAssistantEcho } from '../utils/desktopAssistantAnswer';

describe('voice assistant answers', () => {
  it('keeps answers within the limit intact', () => {
    expect(boundDesktopAssistantAnswer('It won the best game award.', true)).toBe('It won the best game award.');
  });

  it('cuts only a reply that ignores the prompt, with ellipsis only in the final answer', () => {
    const answer = Array.from({ length: 420 }, () => 'word').join(' ');
    const preview = boundDesktopAssistantAnswer(answer, false);
    expect(preview.split(' ')).toHaveLength(DESKTOP_ASSISTANT_ANSWER_LIMIT.words);
    expect(preview).not.toContain('…');
    expect(boundDesktopAssistantAnswer(answer, true)).toBe(preview + '…');
    expect(boundDesktopAssistantAnswer('字'.repeat(3_300), true)).toHaveLength(DESKTOP_ASSISTANT_ANSWER_LIMIT.characters);
    expect(boundDesktopAssistantAnswer('🌕'.repeat(3_300), false)).toHaveLength(DESKTOP_ASSISTANT_ANSWER_LIMIT.characters);
  });

  it('suppresses the literal spoken question in a partial or final model echo', () => {
    const q = 'Is there a release today?';
    expect(withoutDesktopAssistantEcho('Question: Is there a', q, false)).toBe('');
    expect(withoutDesktopAssistantEcho(q, q, true)).toBe('');
    expect(withoutDesktopAssistantEcho(q + '\nNo official release today.', q, true)).toBe('No official release today.');
    expect(withoutDesktopAssistantEcho('No official release today.', q, false)).toBe('No official release today.');
  });
});

describe('Markdown in assistant answers', () => {
  it('shows streamed text the model wrote in Markdown as plain text', () => {
    expect(boundDesktopAssistantAnswer([
      '## Channels',
      'Firefox offers several release channels besides the **Rapid** release:',
      '',
      '- **ESR (Extended Support Release)** – longer security updates.',
      '* **Beta** – next version in testing.',
      'See [Mozilla](https://www.mozilla.org/firefox/channel/) or run `Get-Date`.',
    ].join('\n'), false)).toBe([
      'Channels',
      'Firefox offers several release channels besides the Rapid release:',
      '',
      '- ESR (Extended Support Release) – longer security updates.',
      '- Beta – next version in testing.',
      'See Mozilla (https://www.mozilla.org/firefox/channel/) or run Get-Date.',
    ].join('\n'));
  });

  it('leaves single asterisks and underscores in paths and wildcards alone', () => {
    expect(boundDesktopAssistantAnswer('Delete *.log files in C:\\my_logs\\old_files.', false)).toBe('Delete *.log files in C:\\my_logs\\old_files.');
  });
});

it('takes an app for the whole request only when every word asked for is in its name, as often as it was said', () => {
  for (const [name, request] of [['Snip & Sketch', 'open Snip and Sketch, please'], ['Snip & Sketch', 'Open snip'], ['Slack', 'can you open the Slack app']]) expect(desktopAssistantAppCoversRequest(name, request), request).toBe(true);
  for (const request of ['open Snip and Sketch and snip', 'Open Snip and Sketch and sketch', 'open Snip and Sketch and draw']) expect(desktopAssistantAppCoversRequest('Snip & Sketch', request), request).toBe(false);
});
