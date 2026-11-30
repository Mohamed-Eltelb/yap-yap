const VERSION_RE = /^\d+\.\d+\.\d+$/;

function parseVersion(value: string): [number, number, number] | null {
  const trimmed = value.trim();
  if (!VERSION_RE.test(trimmed)) return null;
  const [major, minor, patch] = trimmed.split('.').map(Number);
  return [major, minor, patch];
}

/** True when `candidate` is strictly newer than `baseline` by semantic version. */
export function isNewerVersion(candidate: string, baseline: string): boolean {
  const next = parseVersion(candidate);
  const prev = parseVersion(baseline);
  if (!next || !prev) return false;
  for (let i = 0; i < 3; i += 1) {
    if (next[i] !== prev[i]) return next[i] > prev[i];
  }
  return false;
}

export type WhatsNewDecision = 'show' | 'stamp' | 'none';

/**
 * Decides what to do about post-update release notes on boot:
 * - Fresh install (onboarding needed) or downgrade: record version silently (`stamp`).
 * - First launch on a newer version (or pre-feature upgrade): show notes (`show`).
 */
export function whatsNewAction(input: {
  currentVersion: string;
  lastSeenVersion?: string;
  onboardingNeeded: boolean;
  isDesktop: boolean;
}): WhatsNewDecision {
  if (!input.isDesktop) return 'none';
  if (input.onboardingNeeded) return 'stamp';
  if (!input.lastSeenVersion) return 'show';
  if (isNewerVersion(input.currentVersion, input.lastSeenVersion)) return 'show';
  if (input.lastSeenVersion !== input.currentVersion) return 'stamp';
  return 'none';
}
