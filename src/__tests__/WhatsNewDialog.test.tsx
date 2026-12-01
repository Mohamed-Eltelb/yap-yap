// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ReleaseNotes } from '../../electron/releaseNotes';
import { WhatsNewDialog } from '../components/WhatsNewDialog';
import { isNewerVersion, whatsNewAction } from '../services/releaseNotes';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
});

afterEach(() => {
  cleanup();
  delete (window as { yapyap?: unknown }).yapyap;
});

describe('version comparison and post-update trigger', () => {
  it('compares semantic versions numerically', () => {
    expect(isNewerVersion('1.3.0', '1.2.0')).toBe(true);
    expect(isNewerVersion('1.2.10', '1.2.9')).toBe(true);
    expect(isNewerVersion('1.2.0', '1.2.0')).toBe(false);
    expect(isNewerVersion('1.1.0', '1.2.0')).toBe(false);
    expect(isNewerVersion('bad', '1.2.0')).toBe(false);
    expect(isNewerVersion('1.2.0', 'bad')).toBe(false);
  });

  it('decides when to show release notes vs stamp silently', () => {
    expect(whatsNewAction({
      currentVersion: '1.3.0',
      lastSeenVersion: undefined,
      onboardingNeeded: true,
      isDesktop: true,
    })).toBe('stamp');

    expect(whatsNewAction({
      currentVersion: '1.3.0',
      lastSeenVersion: undefined,
      onboardingNeeded: false,
      isDesktop: true,
    })).toBe('show');

    expect(whatsNewAction({
      currentVersion: '1.3.0',
      lastSeenVersion: '1.2.0',
      onboardingNeeded: false,
      isDesktop: true,
    })).toBe('show');

    expect(whatsNewAction({
      currentVersion: '1.2.0',
      lastSeenVersion: '1.2.0',
      onboardingNeeded: false,
      isDesktop: true,
    })).toBe('none');

    expect(whatsNewAction({
      currentVersion: '1.1.0',
      lastSeenVersion: '1.2.0',
      onboardingNeeded: false,
      isDesktop: true,
    })).toBe('stamp');

    expect(whatsNewAction({
      currentVersion: '1.3.0',
      lastSeenVersion: '1.2.0',
      onboardingNeeded: false,
      isDesktop: false,
    })).toBe('none');
  });
});

describe('WhatsNewDialog', () => {
  function mountWith(loader: () => Promise<ReleaseNotes | null>) {
    const getReleaseNotes = vi.fn(loader);
    (window as unknown as { yapyap: unknown }).yapyap = {
      updates: {
        get: vi.fn(),
        check: vi.fn(),
        download: vi.fn(),
        install: vi.fn(),
        dismiss: vi.fn(),
        getReleaseNotes,
        onState: vi.fn(() => () => undefined),
      },
    };
    const onClose = vi.fn();
    render(<WhatsNewDialog version="1.3.0" onClose={onClose} />);
    return { getReleaseNotes, onClose };
  }

  it('renders fetched release notes markdown and safe links, and closes on Got it', async () => {
    const { onClose } = mountWith(async () => ({
      version: '1.3.0',
      title: 'Release notes in the app',
      body: '### Highlights\n- **HUD updates** and [docs](https://yapyapapp.site/help.html).',
      url: 'https://yapyapapp.site/release-notes.html#v1.3.0',
    }));

    expect(await screen.findByRole('heading', { name: 'What’s new in Yap Yap v1.3.0' })).toBeTruthy();
    expect(await screen.findByText('Release notes in the app')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Highlights' })).toBeTruthy();

    const docLink = screen.getByRole('link', { name: 'docs' });
    expect(docLink.getAttribute('href')).toBe('https://yapyapapp.site/help.html');
    expect(docLink.getAttribute('target')).toBe('_blank');

    const siteLink = screen.getByRole('link', { name: 'Read on website' });
    expect(siteLink.getAttribute('href')).toBe('https://yapyapapp.site/release-notes.html#v1.3.0');

    await userEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('escapes raw HTML, strips images, and disallows non-http links', async () => {
    const { container } = (() => {
      mountWith(async () => ({
        version: '1.3.0',
        body: '<script>alert(1)</script>\n\n![pic](https://example.com/a.png)\n\n[click](javascript:alert(1))',
        url: 'https://yapyapapp.site/release-notes.html#v1.3.0',
      }));
      return { container: document.body };
    })();

    expect(await screen.findByText('<script>alert(1)</script>')).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.queryByRole('img', { name: 'pic' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'click' })).toBeNull();
    expect(screen.getByText('click')).toBeTruthy();
  });

  it('shows the website cover for the matching release and removes it if unavailable', async () => {
    mountWith(async () => ({
      version: '1.3.0',
      body: '### Highlights',
      url: 'https://yapyapapp.site/release-notes.html#v1.3.0',
    }));

    const cover = await screen.findByRole('img', { name: 'Yap Yap v1.3.0 release cover' });
    expect(cover.getAttribute('src')).toBe('https://yapyapapp.site/assets/release/v1.3.0.webp');
    fireEvent.error(cover);
    expect(screen.queryByRole('img', { name: 'Yap Yap v1.3.0 release cover' })).toBeNull();
    expect(await screen.findByRole('heading', { name: 'Highlights' })).toBeTruthy();
  });

  it('shows offline fallback with website link and lets the user retry', async () => {
    let calls = 0;
    const { getReleaseNotes } = mountWith(async () => {
      calls += 1;
      if (calls === 1) return null;
      return {
        version: '1.3.0',
        body: '- Loaded on retry',
        url: 'https://yapyapapp.site/release-notes.html#v1.3.0',
      };
    });

    expect(await screen.findByText(/Couldn’t load the release notes right now/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Read on website' }).getAttribute('href'))
      .toBe('https://yapyapapp.site/release-notes.html#v1.3.0');

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(getReleaseNotes).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Loaded on retry')).toBeTruthy();
  });
});
