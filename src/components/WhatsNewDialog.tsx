import { useEffect, useState, type ComponentPropsWithoutRef } from 'react';
import Markdown from 'react-markdown';
import { ArrowUpRight } from 'lucide-react';
import type { ReleaseNotes } from '../../electron/releaseNotes';
import { webUrl } from '../../electron/webUrl';
import { SITE_URL, siteLinks } from '../data/links';
import { rawHtmlAsText } from './AnswerMarkdown';
import { SettingsSubdialog } from './SettingsSubdialog';

const primary =
  'px-4 py-1.5 rounded-full bg-[var(--accent-blue-fill)] hover:bg-[var(--accent-blue-hover)] text-white text-[13px] font-medium transition-colors';
const secondary =
  'px-4 py-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-card-solid)] hover:bg-[var(--bg-hover)] text-[13px] font-medium text-[var(--text-primary)] transition-colors';

const remarkPlugins = [rawHtmlAsText];

const markdownComponents = {
  a: ({ href, children }: ComponentPropsWithoutRef<'a'>) => {
    const safe = webUrl(href);
    if (!safe) return <span>{children}</span>;
    return (
      <a
        href={safe}
        target="_blank"
        rel="noreferrer"
        className="underline text-[var(--accent-blue-fill)] hover:opacity-80"
      >
        {children}
      </a>
    );
  },
};

export function WhatsNewDialog({ version, onClose, onNotesLoaded }: {
  version: string;
  onClose: () => void;
  onNotesLoaded?: () => void;
}) {
  const updates = window.yapyap?.updates;
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'fallback'>('loading');
  const [notes, setNotes] = useState<ReleaseNotes | null>(null);
  const [failedCoverVersion, setFailedCoverVersion] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    const loader = updates?.getReleaseNotes?.(version) ?? Promise.resolve(null);
    void loader.then(
      (result) => {
        if (!active) return;
        if (result) {
          setNotes(result);
          setStatus('loaded');
          onNotesLoaded?.();
        } else {
          setNotes(null);
          setStatus('fallback');
        }
      },
      () => {
        if (!active) return;
        setNotes(null);
        setStatus('fallback');
      },
    );
    return () => { active = false; };
  }, [updates, version, attempt, onNotesLoaded]);

  const description = notes?.title ?? (
    status === 'loading' ? 'Loading release notes…' : 'You’re now running the latest version.'
  );
  const websiteUrl = notes?.url ?? `${siteLinks.releaseNotes}#v${version}`;
  const coverUrl = /^\d+\.\d+\.\d+$/.test(version) && failedCoverVersion !== version
    ? `${SITE_URL}/assets/release/v${version}.webp`
    : undefined;

  return (
    <SettingsSubdialog wide title={`What’s new in Yap Yap v${version}`} description={description} onClose={onClose}>
      <div className="px-[22px] pb-5 space-y-4">
        <div className="yy-whats-new-scroll">
          {coverUrl && (
            <img
              key={version}
              className="yy-whats-new-cover"
              src={coverUrl}
              alt={`Yap Yap v${version} release cover`}
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setFailedCoverVersion(version)}
            />
          )}
          {status === 'loading' && (
            <p className="text-[13px] text-[var(--text-secondary)]">Checking what changed in this release…</p>
          )}
          {status === 'loaded' && notes && (
            <div className="yy-whats-new-body yy-answer-markdown">
              <Markdown
                remarkPlugins={remarkPlugins}
                disallowedElements={['img']}
                unwrapDisallowed
                components={markdownComponents}
              >
                {notes.body}
              </Markdown>
            </div>
          )}
          {status === 'fallback' && (
            <div className="space-y-3">
              <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
                Couldn’t load the release notes right now. You can read everything that changed on the website.
              </p>
              <div>
                <button
                  type="button"
                  className={secondary}
                  onClick={() => setAttempt((count) => count + 1)}
                >
                  Try again
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          <a
            href={websiteUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
          >
            <span>Read on website</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
          <button type="button" className={primary} onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </SettingsSubdialog>
  );
}
