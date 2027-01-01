import type { Installer, ReleaseCheck } from './updates';

/** What the app shows about updates: the sidebar card and Settings → About read this. */
export type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'no-release' }
  | { status: 'up-to-date'; version: string }
  /** Only the releases page has this version. Any other update starts downloading as soon as it is found. */
  | { status: 'available'; version: string; method: 'page'; fromStartup?: true }
  | { status: 'downloading'; version: string; percent: number }
  /** `install`: updates in place. `download`: the installer is saved in Downloads (macOS). */
  | { status: 'ready'; version: string; method: 'install' | 'download' }
  /** `version` is set when a download failed, so the card can offer to try again. */
  | { status: 'error'; message: string; version?: string };

export interface UpdateDeps {
  currentVersion: string;
  /** Windows and AppImage builds install in place with electron-updater. */
  inPlace: boolean;
  /** Resolves with the newer version, or undefined when up to date. */
  checkInPlace(): Promise<string | undefined>;
  downloadInPlace(onPercent: (percent: number) => void): Promise<void>;
  installInPlace(): void;
  checkRelease(): Promise<ReleaseCheck>;
  downloadInstaller(installer: Installer, onFraction: (fraction: number) => void): Promise<string>;
  fileExists(file: string): boolean;
  revealFile(file: string): void;
  openUrl(url: string): void;
  readSkipped(): Promise<string>;
  writeSkipped(version: string): Promise<void>;
  onChange(state: UpdateState): void;
}

export class UpdateController {
  private current: UpdateState = { status: 'idle' };
  private pendingCheck?: Promise<UpdateState>;
  private installer?: Installer;
  private releaseUrl?: string;
  private savedFile?: string;

  constructor(private readonly deps: UpdateDeps) {}

  get state(): UpdateState {
    return this.current;
  }

  private set(state: UpdateState) {
    this.current = state;
    this.deps.onChange(state);
  }

  /**
   * Downloads a newer version as soon as it is found, without waiting for the download to finish.
   * At startup, a version the user dismissed stays quiet unless it installs in place. A check from
   * Settings always shows it.
   */
  check(atStartup = false): Promise<UpdateState> {
    const { status } = this.current;
    if (!atStartup && this.current.status === 'ready' && this.savedFileIsGone()) {
      void this.startDownload(this.current.version, true);
      return Promise.resolve(this.current);
    }
    if (status === 'downloading' || status === 'ready') return Promise.resolve(this.current);
    if (!atStartup && status !== 'checking') this.set({ status: 'checking' });
    return this.pendingCheck ??= this.runCheck(atStartup).finally(() => { this.pendingCheck = undefined; });
  }

  private async runCheck(atStartup: boolean): Promise<UpdateState> {
    let next: UpdateState | { status: 'found'; version: string };
    let skipped = false;
    try {
      if (this.deps.inPlace) {
        const version = await this.deps.checkInPlace();
        next = version
          ? { status: 'found', version }
          : { status: 'up-to-date', version: this.deps.currentVersion };
      } else {
        const release = await this.deps.checkRelease();
        if (release.status === 'available') {
          this.installer = release.installer;
          this.releaseUrl = release.url;
          next = release.installer
            ? { status: 'found', version: release.version }
            : { status: 'available', version: release.version, method: 'page' };
          if (atStartup) skipped = await this.deps.readSkipped() === release.version;
        } else {
          next = release;
        }
      }
    } catch {
      next = { status: 'error', message: 'Couldn’t check for updates. Try again later.' };
    }
    // Settings can join the startup check during either the network or preference read.
    const manual = this.current.status === 'checking';
    if (next.status === 'found') {
      // Asking for a dismissed version brings it back, so a failed download is tried again at startup.
      if (manual && !this.deps.inPlace) await this.deps.writeSkipped('').catch(() => undefined);
      // A launch check must not open a file window the user didn't ask for.
      if (manual || !skipped) void this.startDownload(next.version, manual);
      else this.set({ status: 'idle' });
    } else if (manual) {
      this.set(next);
    } else {
      this.set(next.status === 'available' && !skipped ? { ...next, fromStartup: true } : { status: 'idle' });
    }
    return this.current;
  }

  /** Tries a failed download again, or opens the releases page when it has no installer to download. */
  async download(): Promise<void> {
    const state = this.current;
    if (state.status === 'available') {
      if (this.releaseUrl) this.deps.openUrl(this.releaseUrl);
    } else if (state.status === 'error' && state.version) {
      await this.startDownload(state.version, true);
    }
  }

  private async startDownload(version: string, reveal: boolean): Promise<void> {
    this.set({ status: 'downloading', version, percent: 0 });
    const progress = (percent: number) => {
      const rounded = Math.max(0, Math.min(100, Math.round(percent)));
      const now = this.current;
      if (now.status === 'downloading' && now.percent !== rounded) this.set({ ...now, percent: rounded });
    };
    try {
      if (this.deps.inPlace) {
        await this.deps.downloadInPlace(progress);
        this.set({ status: 'ready', version, method: 'install' });
      } else if (this.installer) {
        this.savedFile = await this.deps.downloadInstaller(this.installer, fraction => progress(fraction * 100));
        this.set({ status: 'ready', version, method: 'download' });
        if (reveal) this.deps.revealFile(this.savedFile);
      } else {
        throw new Error('No installer');
      }
    } catch {
      this.set({ status: 'error', version, message: 'The update couldn’t be downloaded. Check your connection and try again.' });
    }
  }

  /** The installer waits in Downloads, where the user can delete or move it while Yap Yap runs. */
  private savedFileIsGone(): boolean {
    return this.savedFile !== undefined && !this.deps.fileExists(this.savedFile);
  }

  /** Restarts into the update, or shows the saved installer, downloading it again if it is gone. */
  install(): void {
    const state = this.current;
    if (state.status !== 'ready') return;
    if (state.method === 'install') this.deps.installInPlace();
    else if (this.savedFileIsGone()) void this.startDownload(state.version, true);
    else if (this.savedFile) this.deps.revealFile(this.savedFile);
  }

  /** Hides the update. Startup stays quiet about it too, unless its download failed: that is tried again. */
  async dismiss(): Promise<void> {
    const state = this.current;
    if (state.status === 'available' || (state.status === 'ready' && state.method === 'download')) {
      await this.deps.writeSkipped(state.version).catch(() => undefined);
    } else if (state.status !== 'error') {
      return;
    }
    if (this.current === state) this.set({ status: 'idle' });
  }
}
