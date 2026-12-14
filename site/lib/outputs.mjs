// Route operation results to outputs associated with their source by `for`.

const eventNames = [
  'microdata:submitted', 'microdata:formerror', 'microdata:editerror',
  'microdata:removed', 'microdata:removeerror', 'microdata:moveerror',
  'pagelove:pending', 'pagelove:saved', 'pagelove:error',
  'pagelove:mutation-applied',
];

function itemName(item) {
  const property = item?.getAttribute?.('itemprop')?.split(/\s+/)[0];
  const type = item?.getAttribute?.('itemtype')?.split(/\s+/).find(value => !value.startsWith('javascript:'));
  const name = property || type?.split(/[:/#]/).at(-1) || 'item';
  return name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, letter => letter.toUpperCase());
}

function messageFor(event) {
  const { detail = {} } = event;
  if (event.type === 'microdata:formerror' || event.type === 'microdata:editerror' || event.type === 'microdata:removeerror' || event.type === 'microdata:moveerror') {
    return { text: detail.error?.reason || detail.error?.message || 'The change failed.', failed: true };
  }
  if (event.type === 'pagelove:error') {
    return { text: `Save failed: ${detail.error?.message || detail.message || 'Unknown error'}`, failed: true };
  }
  if (event.type === 'microdata:submitted') {
    return { text: `${itemName(detail.item)} ${(detail.created ?? Boolean(detail.property)) ? 'added' : 'edited'}. Waiting for automatic persistence…` };
  }
  if (event.type === 'microdata:removed') {
    return { text: `${itemName(detail.item)} removed. Waiting for automatic persistence…` };
  }
  if (event.type === 'pagelove:pending') {
    const action = { POST: 'added', PUT: 'edited', DELETE: 'removed', MOVE: 'moved' }[detail.method];
    return { text: `${itemName(detail.element)} ${action || 'changed'}. Waiting for automatic persistence…` };
  }
  if (event.type === 'pagelove:saved') {
    return { text: `${detail.method} saved automatically. Reload to see the stored board.` };
  }
  return { text: `${detail.method} received from another visitor.` };
}

export function startOutputs({ document = globalThis.document } = {}) {
  if (!document) throw new TypeError('A document is required');
  function onResult(event) {
    const source = event.detail?.source || event.target;
    const ids = new Set();
    for (let node = source; node && node !== document; node = node.parentElement) {
      if (node.id) ids.add(node.id);
    }
    if (!ids.size) return;
    const { text, failed } = messageFor(event);
    for (const output of document.querySelectorAll('output[for]')) {
      if (![...output.htmlFor].some(id => ids.has(id))) continue;
      if (failed) output.dataset.state = 'failed';
      else delete output.dataset.state;
      output.value = text;
    }
  }
  for (const name of eventNames) document.addEventListener(name, onResult);
  return { stop() {
    for (const name of eventNames) document.removeEventListener(name, onResult);
  } };
}

if (typeof document !== 'undefined') startOutputs();
