/** An on/off switch. */
export function Toggle({
  label,
  checked,
  onChange,
  disabled,
  describedBy,
}: {
  label: string;
  checked: boolean;
  onChange: (val: boolean) => void;
  /** It can still be reached, so that its explanation can be read, but pressing it does nothing. */
  disabled?: boolean;
  /** Id of the text that explains the switch. */
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      onClick={() => { if (!disabled) onChange(!checked); }}
      className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full transition-colors aria-disabled:opacity-50 aria-disabled:cursor-default ${
        checked ? 'bg-[var(--accent-blue-fill)]' : 'bg-[var(--bg-switch-off)]'
      }`}
    >
      <span
        className={`inline-block h-[16px] w-[16px] transform rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-[21px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}
