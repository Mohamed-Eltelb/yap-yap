export type HudAction =
  | {
    type:
      | 'stop'
      | 'cancel'
      | 'pause'
      | 'resume'
      | 'undo'
      | 'dismiss'
      | 'paste-result'
      | 'edit-targets'
      | 'retry'
      | 'update-download'
      | 'update-install'
      | 'update-later';
  }
  | { type: 'update-hide'; key: string }
  | { type: 'copy'; text: string }
  | { type: 'apply-transform'; id: string }
  | { type: 'select-target'; target: string };

/** What a hook shortcut press asks the HUD to show. */
export type ShortcutPhase = 'armed' | 'list' | 'closed' | 'busy';
