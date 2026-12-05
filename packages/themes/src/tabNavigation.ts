export function tabIndexForKey(key: string, index: number, items: readonly { disabled?: boolean }[]) {
  switch (key) {
    case 'Home': index = -1; break;
    case 'End': index = items.length; break;
    case 'ArrowRight': case 'ArrowLeft': break;
    default: return undefined;
  }
  const step = key === 'End' || key === 'ArrowLeft' ? -1 : 1;
  for (let offset = 1; offset <= items.length; offset++) {
    const next = (index + step * offset + items.length) % items.length;
    if (!items[next].disabled) return next;
  }
}
