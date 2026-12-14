import { pageloveHold, pageloveRelease } from './pagelove.mjs';
import { validateMicrodataWrite } from './microdom.mjs';
import { propertyElements } from './schema-properties.mjs';

export function startEditable({ document = globalThis.document } = {}) {
  if (!document) throw new TypeError('A document is required');
  const active = new WeakMap();
  const selector = '[data-activatable="editable"]';

  function selectContents(element) {
    const selection = globalThis.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function start(element) {
    if (active.has(element)) return;
    active.set(element, { original: element.textContent });
    pageloveHold(element);
    element.contentEditable = 'true';
    element.focus();
    selectContents(element);
  }

  function finish(element, save) {
    const state = active.get(element);
    if (!state) return;
    active.delete(element);
    element.removeAttribute('contenteditable');
    if (save) {
      const value = element.textContent.trim();
      const placeholder = element.getAttribute('data-activatable-placeholder') || 'Untitled';
      const text = value || state.original || placeholder;
      try {
        const owners = new Set([element.parentElement?.closest('[itemscope]'),
          ...document.querySelectorAll('[itemscope][itemref]')]);
        for (const scope of owners) {
          if (!scope || !propertyElements(scope).includes(element)) continue;
          for (const name of element.getAttribute('itemprop')?.match(/\S+/g) ?? []) {
            validateMicrodataWrite(scope, name, text);
          }
        }
        element.textContent = text;
      } catch (error) {
        element.textContent = state.original;
        pageloveRelease(element, { save: false });
        element.dispatchEvent(new CustomEvent('microdata:editerror', { bubbles: true, detail: { error } }));
        return;
      }
    } else {
      element.textContent = state.original;
    }
    pageloveRelease(element, { save });
  }

  function onDoubleClick(event) {
    const element = event.target.closest(selector);
    if (element) start(element);
  }

  function onKeydown(event) {
    const element = event.target.closest(selector);
    if (!element || !active.has(element)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      element.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(element, false);
    }
  }

  function onBlur(event) {
    if (active.has(event.target)) finish(event.target, true);
  }

  function onPaste(event) {
    const element = event.target.closest(selector);
    if (!active.has(element)) return;
    event.preventDefault();
    const text = event.clipboardData?.getData('text/plain') ?? '';
    const selection = globalThis.getSelection();
    if (!selection.rangeCount) return;
    selection.deleteFromDocument();
    selection.getRangeAt(0).insertNode(document.createTextNode(text));
    selection.collapseToEnd();
  }

  document.addEventListener('dblclick', onDoubleClick);
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('blur', onBlur, true);
  document.addEventListener('paste', onPaste);

  return {
    start,
    stop() {
      document.removeEventListener('dblclick', onDoubleClick);
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('blur', onBlur, true);
      document.removeEventListener('paste', onPaste);
    },
  };
}

export const editable = typeof document === 'undefined' ? null : startEditable();
