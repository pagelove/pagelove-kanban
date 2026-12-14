import { editable } from './editable.mjs';

export function startActivatable({
  document = globalThis.document,
  MutationObserver = globalThis.MutationObserver,
  editor = editable,
} = {}) {
  if (!document) throw new TypeError('A document is required');

  function prepare(element) {
    if (!element.hasAttribute('tabindex')) element.tabIndex = 0;
  }

  function onKeydown(event) {
    if (event.defaultPrevented || (event.key !== 'Enter' && event.key !== ' ')) return;
    const element = event.target.closest?.('[data-activatable]');
    if (!element || element !== event.target) return;
    const action = element.getAttribute('data-activatable');
    if (action === 'editable') {
      if (!editor || element.contentEditable === 'true') return;
      event.preventDefault();
      editor.start(element);
      return;
    }
    const control = element.querySelector(action || '[commandfor][command]');
    if (!control) return;
    event.preventDefault();
    control.click();
  }

  document.addEventListener('keydown', onKeydown);
  for (const element of document.querySelectorAll('[data-activatable]')) prepare(element);
  const observer = MutationObserver && document.documentElement
    ? new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches?.('[data-activatable]')) prepare(node);
          for (const element of node.querySelectorAll?.('[data-activatable]') ?? []) prepare(element);
        }
      }
    })
    : null;
  observer?.observe(document.documentElement, { subtree: true, childList: true });

  return {
    stop() {
      observer?.disconnect();
      document.removeEventListener('keydown', onKeydown);
    },
  };
}

if (typeof document !== 'undefined') startActivatable();
