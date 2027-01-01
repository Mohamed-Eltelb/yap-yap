/** HUD window flags that keep a click from taking focus away from the destination app. */
export function hudWindowOptions(platform: NodeJS.Platform): {
  focusable: false;
  acceptFirstMouse: true;
  type?: 'panel';
} {
  return {
    focusable: false,
    // On macOS the first click on an inactive window otherwise only focuses it, which
    // drops the destination selection before Transforms can replace it.
    acceptFirstMouse: true,
    ...(platform === 'darwin' ? { type: 'panel' as const } : {}),
  };
}
