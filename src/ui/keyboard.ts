export function isPaletteShortcut(
  event: Pick<KeyboardEvent, 'defaultPrevented' | 'ctrlKey' | 'metaKey' | 'key'>,
) {
  return !event.defaultPrevented && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
}

type Target = { focus: () => void; disabled?: boolean };
export function moveFocus(key: string, targets: Target[], current: unknown, dismiss?: () => void) {
  if (key === 'Escape' && dismiss) {
    dismiss();
    return true;
  }
  const enabled = targets.filter((t) => !t.disabled);
  const count = enabled.length;
  if (!count) return false;
  const index = enabled.findIndex((t) => t === current);
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      enabled[(index + 1) % count].focus();
      break;
    case 'ArrowUp':
    case 'ArrowLeft':
      enabled[index <= 0 ? count - 1 : index - 1].focus();
      break;
    case 'Home':
      enabled[0].focus();
      break;
    case 'End':
      enabled[count - 1].focus();
      break;
    default:
      return false;
  }
  return true;
}
export function trapFocus(targets: Target[], current: unknown, reverse: boolean) {
  if (!targets.length) return true;
  if (current !== targets[reverse ? 0 : targets.length - 1] && targets.some((t) => t === current))
    return false;
  targets[reverse ? targets.length - 1 : 0].focus();
  return true;
}
