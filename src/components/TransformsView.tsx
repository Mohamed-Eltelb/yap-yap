import { useEffect, useState, type FormEvent } from 'react';
import { Plus, WandSparkles, X } from 'lucide-react';
import { addCapturedKey, findShortcutConflict, shortcutsOverlap, transformAccelerator } from '../../electron/shortcutBindings';
import { BUILT_IN_TRANSFORMS, MAX_TRANSFORM_NAME, MAX_TRANSFORM_PROMPT, transformShortcuts, type TransformPreset } from '../services/transforms';
import type { SettingsState } from '../types/app';
import { formatKeyName } from '../utils/shortcutKeys';
import { WindowControls } from './YapLogo';

interface Props {
  settings: SettingsState;
  onUpdateSettings: (patch: Partial<SettingsState>) => void;
  onCapturingShortcutChange: (capturing: boolean) => void;
  unavailableShortcuts: (string | null)[];
}

const primaryButton = 'rounded-full bg-[var(--btn-dark-bg)] px-3.5 py-2 text-sm text-[var(--btn-dark-text)] hover:opacity-90';
const secondaryButton = 'rounded-lg px-3 py-1.5 text-sm hover:bg-[var(--bg-hover)]';
const field = 'w-full rounded-lg border border-[var(--border-subtle)] bg-transparent px-3 py-2 text-sm';

function shortcutLabel(combo: string[]): string {
  const mac = window.yapyap?.platform === 'darwin';
  return combo.map((key) => mac && /ctrl/i.test(key) ? 'Cmd' : key.replace(/^(Left|Right) /, '')).join(' + ');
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
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={secondaryButton} onClick={() => {
        setShortcutError('');
        setCapturing(kind);
      }}>
        {capturing === kind ? 'Press keys…' : combo.length ? shortcutLabel(combo) : 'Set shortcut'}
      </button>
      {combo.length > 0 && (
        <button type="button" className={secondaryButton} onClick={() => {
          setCapturing(undefined);
          setShortcutError('');
          if (kind === 'picker') onUpdateSettings({ transformPickerShortcut: [] });
          else setDraft((current) => current && { ...current, shortcut: [] });
        }}>Remove shortcut</button>
      )}
    </div>
  );

  const builtIn = BUILT_IN_TRANSFORMS.find(({ id }) => id === draft?.id);
  const savedPreset = transforms.find(({ id }) => id === draft?.id);
  return (
    <div className="flex h-full flex-1 flex-col overflow-y-auto bg-[var(--bg-main)]">
      <div className="sticky top-0 z-20 flex justify-end px-3 pb-1 pt-2 app-drag"><WindowControls /></div>
      <div className="yy-dictionary mx-auto w-full max-w-[880px] px-5 pb-10 sm:px-6">
        <header className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <h1 className="yy-page-title text-[clamp(28px,4vw,36px)] font-bold tracking-tight">Transforms</h1>
          <button className={primaryButton} type="button" onClick={() =>
            edit({ id: crypto.randomUUID(), name: '', prompt: '', shortcut: [] })}>
            <Plus size={16} className="mr-1 inline" aria-hidden="true" />New transform
          </button>
        </header>
        <p className="mb-5 text-sm text-[var(--text-secondary)]">
          Select text in another app, then open the picker with its shortcut or from the Yap Yap tray menu.
          You can also assign a shortcut to run a transform directly.
        </p>
        <section aria-label="Transform picker shortcut" className="mb-5 rounded-xl border border-[var(--border-subtle)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Open transform picker</h2>
            {shortcutControl('picker', transformPickerShortcut)}
          </div>
          {unavailableShortcuts.includes(null) && <p role="status" className="mt-1 text-sm text-[var(--text-secondary)]">This shortcut is unavailable. Choose another combination.</p>}
        </section>
        {shortcutError && <p role="alert" className="mb-4 text-sm text-red-700 dark:text-red-300">{shortcutError}</p>}
        {draft && (
          <form onSubmit={save} className="mb-5 grid gap-3 rounded-xl border border-[var(--border-subtle)] p-4">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{savedPreset ? 'Edit transform' : 'Create transform'}</h2>
              <button type="button" className={secondaryButton} aria-label="Close transform editor" onClick={() => edit(undefined)}><X size={16} /></button>
            </div>
            <label className="grid gap-1 text-sm">Name
              <input className={field} required maxLength={MAX_TRANSFORM_NAME} value={draft.name} onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })} />
            </label>
            <label className="grid gap-1 text-sm">Prompt
              <textarea className={field} required rows={4} maxLength={MAX_TRANSFORM_PROMPT} value={draft.prompt} onChange={(event) =>
                setDraft({ ...draft, prompt: event.target.value })} />
            </label>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Direct shortcut</span>{shortcutControl('preset', draft.shortcut)}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="submit" className={primaryButton} disabled={!!capturing || !draft.name.trim() || !draft.prompt.trim()}>Save transform</button>
              <button type="button" className={secondaryButton} onClick={() => edit(undefined)}>Cancel</button>
              {builtIn ? (
                <button type="button" className={secondaryButton} onClick={() => setDraft({ ...builtIn, shortcut: draft.shortcut })}>Reset name and prompt</button>
              ) : savedPreset && (
                <button type="button" className={secondaryButton} onClick={() => {
                  onUpdateSettings({ transforms: transforms.filter(({ id }) => id !== draft.id) });
                  edit(undefined);
                }}>Delete transform</button>
              )}
            </div>
          </form>
        )}
        <ul className="grid gap-2">
          {transforms.map((preset) => (
            <li key={preset.id}>
              <button type="button" onClick={() => edit(preset)}
                className="flex w-full items-center gap-3 rounded-xl border border-[var(--border-subtle)] p-3 text-start hover:bg-[var(--bg-hover)]">
                <WandSparkles size={17} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0 grow">
                  <span className="block truncate font-semibold">{preset.name}</span>
                  <span className="block truncate text-sm text-[var(--text-secondary)]">{preset.prompt}</span>
                </span>
                {preset.shortcut.length > 0 && (
                  <kbd className="shrink-0 text-xs text-[var(--text-secondary)]">
                    {unavailableShortcuts.includes(preset.id) ? 'Shortcut unavailable' : shortcutLabel(preset.shortcut)}
                  </kbd>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
