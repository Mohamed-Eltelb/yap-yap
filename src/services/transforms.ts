import { transformAccelerator, type TransformShortcut } from '../../electron/shortcutBindings';

export interface TransformPreset {
  id: string;
  name: string;
  prompt: string;
  shortcut: string[];
}

export const DEFAULT_TRANSFORM_PICKER = ['Ctrl', 'Shift', 'F9'];
export const MAX_TRANSFORM_NAME = 60;
export const MAX_TRANSFORM_PROMPT = 4000;

export const BUILT_IN_TRANSFORMS: TransformPreset[] = [
  {
    id: 'polish',
    name: 'Polish',
    prompt: 'Fix grammar, spelling, and punctuation. Improve clarity and readability while preserving the meaning, tone, and language of the original.',
    shortcut: [],
  },
  {
    id: 'prompt-engineer',
    name: 'Prompt Engineer',
    prompt: 'Turn these notes into a clear, actionable prompt for an AI assistant. Make the objective, relevant context, requirements, and requested output explicit wherever the notes provide them. Preserve the original language and intent. Do not invent missing requirements.',
    shortcut: [],
  },
];

export function readTransformShortcut(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value) || !value.every((key) => typeof key === 'string')) return fallback;
  return value.length === 0 || transformAccelerator(value) ? value : fallback;
}

export function readTransforms(value: unknown): TransformPreset[] {
  if (!Array.isArray(value)) return BUILT_IN_TRANSFORMS;
  const presets = new Map(BUILT_IN_TRANSFORMS.map((preset) => [preset.id, preset]));
  for (const item of value) {
    if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.prompt !== 'string') continue;
    const name = item.name.trim().slice(0, MAX_TRANSFORM_NAME);
    const prompt = item.prompt.trim().slice(0, MAX_TRANSFORM_PROMPT);
    if (!item.id || !name || !prompt) continue;
    presets.set(item.id, { id: item.id, name, prompt, shortcut: readTransformShortcut(item.shortcut) });
  }
  return [...presets.values()];
}

export function transformShortcuts(picker: string[], presets: TransformPreset[]): TransformShortcut[] {
  return [{ id: null, combo: picker }, ...presets.map(({ id, name, shortcut }) => ({ id, name, combo: shortcut }))];
}
