interface RelaunchingApp {
  relaunch(): void;
  quit(): void;
}

/** The normal quit path restores system audio and shuts down the live sockets and key hook. */
export function restartForMacAccess(app: RelaunchingApp, status?: string): boolean {
  if (status === 'armed' || status === 'recording' || status === 'processing') return false;
  app.relaunch();
  app.quit();
  return true;
}
