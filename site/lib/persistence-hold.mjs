// Shared with DOM enhancements that need to change markup without queuing a write.
const heldElements = new WeakSet();
export const releaseHandlers = new Set();

export function isHeld(element) {
  for (let node = element?.nodeType === 3 ? element.parentElement : element; node; node = node.parentElement) {
    if (heldElements.has(node)) return true;
  }
  return false;
}

export function pageloveHold(element) {
  if (element) heldElements.add(element);
}

export function pageloveRelease(element, { save = true } = {}) {
  if (!element || !heldElements.has(element)) return;
  for (const handler of releaseHandlers) handler.drain();
  heldElements.delete(element);
  if (save) for (const handler of releaseHandlers) handler.save(element);
}

export function withoutSaving(element, change) {
  if (isHeld(element)) return change();
  // Process pending user edits before holding this element for an enhancement.
  for (const handler of releaseHandlers) handler.drain();
  pageloveHold(element);
  try {
    return change();
  } finally {
    pageloveRelease(element, { save: false });
  }
}
