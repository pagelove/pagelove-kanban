import { boundFormIn, formBinding, invokerScope } from './form-binding.mjs';
import { validateTransfer } from './schema-properties.mjs';
import { occurrenceRoot } from './microdom.mjs';

function addButtonFor(owner, item) {
  const properties = item.getAttribute('itemprop')?.split(/\s+/);
  if (!owner || !properties?.length) return;
  const opener = 'button[command="show-modal"]';
  const local = owner.querySelectorAll(opener);
  const explicit = owner.ownerDocument.querySelectorAll(`${opener}[data-scope]`);
  for (const button of new Set([...local, ...explicit])) {
    const dialog = button.commandForElement ?? owner.ownerDocument.getElementById(button.getAttribute('commandfor') || '');
    const form = dialog?.localName === 'dialog' && boundFormIn(dialog);
    if (!form) continue;
    try {
      const { type, property, mode } = formBinding(form);
      if (mode !== 'edit' && properties.includes(property) && invokerScope(button, type) === owner) return button;
    } catch {
      // A button with an invalid binding cannot add this item.
    }
  }
}

export function startRemovable({ document = globalThis.document } = {}) {
  if (!document) throw new TypeError('A document is required');

  function onKeydown(event) {
    if (event.defaultPrevented || event.key !== 'Delete') return;
    if (event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const element = event.target.closest?.('[data-removable]');
    if (!element?.hasAttribute('itemscope')) return;

    const root = occurrenceRoot(element);
    const source = root.parentElement;
    const siblings = [...source.querySelectorAll('[data-removable][itemscope]')]
      .filter(item => occurrenceRoot(item).parentElement === source);
    const index = siblings.indexOf(element);
    const sibling = siblings[index + 1] || siblings[index - 1];
    const selector = element.id ? `#${element.id}` : '';
    event.preventDefault();
    try {
      validateTransfer(root);
    } catch (error) {
      document.dispatchEvent(new CustomEvent('microdata:removeerror', { detail: { error, source } }));
      return;
    }
    root.remove();
    const focusTarget = sibling || addButtonFor(source.closest('[itemscope]'), element);
    focusTarget?.focus({ preventScroll: true });
    document.dispatchEvent(new CustomEvent('microdata:removed', {
      detail: { item: element, selector, source },
    }));
  }

  document.addEventListener('keydown', onKeydown);
  return {
    stop() {
      document.removeEventListener('keydown', onKeydown);
    },
  };
}

if (typeof document !== 'undefined') startRemovable();
