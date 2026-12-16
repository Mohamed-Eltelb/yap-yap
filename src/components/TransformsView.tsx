import { useEffect, useState, type FormEvent } from 'react';
import { Pencil, X } from 'lucide-react';
import { addCapturedKey, findShortcutConflict, shortcutsOverlap, transformAccelerator } from '../../electron/shortcutBindings';
import { BUILT_IN_TRANSFORMS, MAX_TRANSFORM_NAME, MAX_TRANSFORM_PROMPT, transformShortcuts, type TransformPreset } from '../services/transforms';
import type { SettingsState } from '../types/app';
import { displayKey, formatKeyName } from '../utils/shortcutKeys';
import { SettingsSubdialog } from './SettingsSubdialog';
import { WindowControls } from './YapLogo';

interface Props {
  settings: SettingsState;
  onUpdateSettings: (patch: Partial<SettingsState>) => void;
  onCapturingShortcutChange: (capturing: boolean) => void;
  unavailableShortcuts: (string | null)[];
}

const primaryButton = 'px-4 py-2 rounded-full bg-[var(--btn-dark-bg)] text-[var(--btn-dark-text)] text-[13px] font-semibold hover:opacity-90 transition-opacity disabled:opacity-50';
const secondaryButton = 'px-4 py-2 rounded-full border border-[var(--border-strong)] text-[13px] font-medium hover:bg-[var(--bg-hover)] transition-colors';
const field = 'mt-1.5 w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-input)] border border-[var(--border-strong)] text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--text-primary)]/15';

function shortcutKeys(combo: string[]): string[] {
  const mac = window.yapyap?.platform === 'darwin';
  return combo.map((key) => mac && /ctrl/i.test(key) ? 'Command' : displayKey(key.replace(/^(Left|Right) /, '')));
}

export function TransformsView({ settings, onUpdateSettings, onCapturingShortcutChange, unavailableShortcuts }: Props) {
  const { transforms, transformPickerShortcut, shortcuts } = settings;
  const [draft, setDraft] = useState<TransformPreset>();
  const [capturing, setCapturing] = useState<'picker' | 'preset'>();
  const [shortcutError, setShortcutError] = useState('');

  useEffect(() => {
    if (!capturing) return;
    window.yapyap?.setShortcutEditorOpen?.(true);
    onCapturingShortcutChange(true);
    const pressed = new Map<string, number>();
    const cancel = () => setCapturing(undefined);
    const platform = window.yapyap?.platform;
    const keyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        cancel();
        return;
      }
      const name = platform === 'darwin' && event.key === 'Meta' ? 'Ctrl'
        : platform === 'darwin' && event.key === 'Control' ? 'Unsupported modifier'
          : formatKeyName(event);
      addCapturedKey(pressed, name, event.timeStamp);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (!pressed.size) return;
      event.preventDefault();
      event.stopPropagation();
      const combo = [...pressed.keys()];
      cancel();
      if (!transformAccelerator(combo)) {
        setShortcutError('Use an available modifier with a letter, number, or function key. For example, Ctrl or Cmd + Shift + F8.');
        return;
      }
      const target = capturing === 'picker' ? null : draft?.id;
      const conflict = findShortcutConflict(shortcuts, undefined, combo, platform)
        || transformShortcuts(transformPickerShortcut, transforms).some((binding) =>
          binding.id !== target && shortcutsOverlap(binding.combo, combo, platform));
      if (conflict) {
        setShortcutError('This shortcut is already in use.');
        return;
      }
      if (capturing === 'picker') onUpdateSettings({ transformPickerShortcut: combo });
      else setDraft((current) => current && { ...current, shortcut: combo });
    };
    window.addEventListener('keydown', keyDown, true);
    window.addEventListener('keyup', keyUp, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', keyDown, true);
      window.removeEventListener('keyup', keyUp, true);
      window.removeEventListener('blur', cancel);
      window.yapyap?.setShortcutEditorOpen?.(false);
      onCapturingShortcutChange(false);
    };
  }, [capturing, draft?.id, onCapturingShortcutChange, onUpdateSettings, shortcuts, transformPickerShortcut, transforms]);

  const edit = (preset: TransformPreset | undefined) => {
    setCapturing(undefined);
    setShortcutError('');
    setDraft(preset);
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!draft?.name.trim() || !draft.prompt.trim() || capturing) return;
    const saved = { ...draft, name: draft.name.trim(), prompt: draft.prompt.trim() };
    onUpdateSettings({ transforms: transforms.some(({ id }) => id === saved.id)
      ? transforms.map((item) => item.id === saved.id ? saved : item)
      : [...transforms, saved] });
    edit(undefined);
  };

  const shortcutControl = (kind: 'picker' | 'preset', combo: string[]) => (
    <div className="yy-shortcut-controls">
      <div className="yy-shortcut-field" data-capturing={capturing === kind}>
        <button type="button" className="yy-shortcut-edit" onClick={() => {
          setShortcutError('');
          setCapturing(kind);
        }}>
          {capturing === kind ? <span role="status" className="yy-shortcut-prompt">Press keys…</span>
            : combo.length ? shortcutKeys(combo).map((key, index) => <kbd key={index} className="yy-keycap">{key}</kbd>)
              : <span className="yy-shortcut-hold">Set shortcut</span>}
        </button>
        {combo.length > 0 && (
          <button type="button" className="yy-shortcut-remove" aria-label="Remove shortcut" onClick={() => {
            setCapturing(undefined);
            setShortcutError('');
            if (kind === 'picker') onUpdateSettings({ transformPickerShortcut: [] });
            else setDraft((current) => current && { ...current, shortcut: [] });
          }}><X size={16} aria-hidden="true" /></button>
        )}
      </div>
      {shortcutError && (kind === 'preset') === Boolean(draft) && (
        <p role="alert" className="yy-dictionary-word-error text-xs">{shortcutError}</p>
      )}
      {unavailableShortcuts.includes(kind === 'picker' ? null : draft?.id ?? '') && (
        <p role="status" className="text-xs text-[var(--text-secondary)]">This shortcut is unavailable.</p>
      )}
    </div>
  );

  const builtIn = BUILT_IN_TRANSFORMS.find(({ id }) => id === draft?.id);
  const savedPreset = transforms.find(({ id }) => id === draft?.id);
  return (
    <div className="flex-1 h-full overflow-y-auto bg-[var(--bg-main)] flex flex-col relative">
      <div className="sticky top-0 z-20 flex items-center justify-end px-3 pt-2 pb-1 app-drag"><WindowControls /></div>
      <div className="yy-dictionary w-full max-w-[1200px] mx-auto px-5 pb-10 pt-1 sm:px-6">
        <header className="flex items-center justify-between gap-3 mb-2">
          <h1 className="yy-page-title text-[clamp(28px,4vw,36px)] font-bold tracking-tight">Transforms</h1>
          <button type="button" onClick={() => edit({ id: crypto.randomUUID(), name: '', prompt: '', shortcut: [] })}
            className="shrink-0 px-3.5 py-2 rounded-full bg-[var(--btn-dark-bg)] text-[var(--btn-dark-text)] text-sm hover:opacity-90 transition-opacity">
            New transform
          </button>
        </header>
        <p className="mb-4 text-[13.5px] text-[var(--text-secondary)]">
          Select text in another app, then choose a transform to rewrite it.
        </p>
        <section aria-label="Transform picker shortcut" className="yy-shortcut-row mb-4 border-y border-[var(--border-subtle)] py-3">
          <div>
            <h2 className="text-[13.5px] font-medium">Open transform picker</h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">Transforms are also available in the Yap Yap tray menu.</p>
          </div>
          {shortcutControl('picker', transformPickerShortcut)}
        </section>
        <ul className="yy-snippet-grid grid gap-3">
          {transforms.map((preset) => (
            <li key={preset.id} className="yy-snippet group rounded-xl">
              <button type="button" onClick={() => edit(preset)} aria-label={`Edit ${preset.name}`}
                className="block w-full min-w-0 text-start">
                <span className="flex items-center gap-2">
                  <strong dir="auto" className="yy-snippet-trigger flex-1 min-w-0 truncate">{preset.name}</strong>
                  <span className="yy-dictionary-row-action yy-dictionary-menu-trigger" aria-hidden="true"><Pencil size={14} /></span>
                </span>
                <span dir="auto" className="yy-snippet-expansion">{preset.prompt}</span>
                {preset.shortcut.length > 0 && (
                  <span className="mt-2 flex flex-wrap gap-1 text-xs text-[var(--text-secondary)]">
                    {unavailableShortcuts.includes(preset.id) ? 'Shortcut unavailable'
                      : shortcutKeys(preset.shortcut).map((key, index) => <kbd key={index} className="yy-keycap">{key}</kbd>)}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
      {draft && (
        <SettingsSubdialog
          title={savedPreset ? 'Edit transform' : 'New transform'}
          description="Set the instructions Yap Yap follows when rewriting selected text."
          onClose={() => edit(undefined)}
          wide
        >
          <form onSubmit={save} className="px-5 pb-5 sm:px-6">
            <label className="block text-[13px] font-medium">Name
              <input className={field} required maxLength={MAX_TRANSFORM_NAME} value={draft.name} onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })} />
            </label>
            <label className="mt-4 block text-[13px] font-medium">Prompt
              <textarea className={`${field} resize-y`} required rows={4} maxLength={MAX_TRANSFORM_PROMPT} value={draft.prompt}
                onChange={(event) => setDraft({ ...draft, prompt: event.target.value })} />
            </label>
            <div className="yy-shortcut-row mt-4">
              <div>
                <p className="text-[13px] font-medium">Direct shortcut</p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">Optional. Runs this transform from any app.</p>
              </div>
              {shortcutControl('preset', draft.shortcut)}
            </div>
            <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
              {builtIn ? (
                <button type="button" className="mr-auto text-[13px] text-[var(--text-secondary)] hover:underline"
                  onClick={() => setDraft({ ...builtIn, shortcut: draft.shortcut })}>Reset name and prompt</button>
              ) : savedPreset && (
                <button type="button" className="yy-dictionary-word-error mr-auto text-[13px] hover:underline" onClick={() => {
                  onUpdateSettings({ transforms: transforms.filter(({ id }) => id !== draft.id) });
                  edit(undefined);
                }}>Delete transform</button>
              )}
              <button type="button" className={secondaryButton} onClick={() => edit(undefined)}>Cancel</button>
              <button type="submit" className={primaryButton} disabled={!!capturing || !draft.name.trim() || !draft.prompt.trim()}>Save transform</button>
            </div>
          </form>
        </SettingsSubdialog>
      )}
    </div>
  );
}
