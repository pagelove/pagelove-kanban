// Apply Pagelove's HTML microdata mutation stream to the current document.

export function parseMutation(data, Parser = globalThis.DOMParser) {
  const page = new Parser().parseFromString(data, 'text/html');
  const item = page.querySelector('[itemtype~="https://pagelove.org/Mutation"]');
  if (!item) return null;
  const property = name => item.querySelector(`[itemprop="${name}"]`);
  return {
    method: property('method')?.textContent?.trim().toUpperCase() ?? '',
    selector: property('selector')?.textContent?.trim() ?? '',
    path: property('path')?.textContent?.trim() ?? '',
    host: property('host')?.textContent?.trim() ?? '',
    body: property('body')?.innerHTML ?? '',
    etag: property('etag')?.textContent?.trim() ?? '',
    destination: property('destination')?.textContent?.trim() ?? '',
    placement: property('placement')?.textContent?.trim().toLowerCase() ?? '',
  };
}

export function parseReset(data, Parser = globalThis.DOMParser) {
  const page = new Parser().parseFromString(data, 'text/html');
  return page.querySelector('[itemprop="reason"]')?.textContent?.trim() || 'unknown';
}

function insertionPoint(document, destination) {
  const range = /^selector=(.+?)(?:;\s*placement=(append|prepend|before|after))?$/i.exec(destination);
  return document.querySelector(range ? range[1].trim() : destination);
}

export function applyMutation(document, mutation) {
  const { method, selector, body } = mutation;
  const target = document.querySelector(selector);
  if (!target) throw new Error(`Mutation target not found: ${selector}`);
  const placement = mutation.placement?.toLowerCase();
  let result = null;

  if (method === 'DELETE') {
    target.remove();
  } else if (method === 'MOVE') {
    const destination = insertionPoint(document, mutation.destination);
    if (!destination) throw new Error(`MOVE destination not found: ${mutation.destination}`);
    if (placement === 'append') destination.append(target);
    else if (placement === 'prepend') destination.prepend(target);
    else if (placement === 'before') destination.before(target);
    else if (placement === 'after') destination.after(target);
    else throw new Error(`Unknown MOVE placement: ${placement}`);
    result = target;
  } else if (method === 'POST' || method === 'PUT') {
    const template = document.createElement('template');
    template.innerHTML = body.trim();
    const node = template.content.firstElementChild;
    if (!node) throw new Error(`${method} mutation has no element body`);
    if (method === 'PUT') {
      // Edit-aware replacement: if the user is actively editing inside the
      // target, don't clobber the in-progress edit. Swap the live editing
      // element into the incoming version (preserving focus and text), so
      // remote changes to sibling properties still apply.
      const editing = target.hasAttribute('contenteditable')
        ? target
        : target.querySelector('[contenteditable]');
      if (editing) {
        const prop = editing.getAttribute('itemprop');
        const counterpart = prop && node.querySelector(`[itemprop="${prop}"]`);
        if (!counterpart) {
          // The element being edited no longer exists in the incoming
          // version — keep the local node untouched rather than destroy the
          // in-progress edit. A later edit exit or sync reconciles.
          return target;
        }
        counterpart.replaceWith(editing);
      }
      target.replaceWith(node);
    }
    else if (placement === 'append') target.append(node);
    else if (placement === 'prepend') target.prepend(node);
    else if (placement === 'before') target.before(node);
    else if (placement === 'after') target.after(node);
    else throw new Error(`Unknown POST placement: ${placement}`);
    result = node;
  } else {
    throw new Error(`Unknown mutation method: ${method}`);
  }

  return result;
}

function startStream({
  document = globalThis.document,
  EventSource = globalThis.EventSource,
  Parser = globalThis.DOMParser,
  pagelove = null,
  url = globalThis.location?.pathname,
  location = globalThis.location,
  parse = data => parseMutation(data, Parser),
  connectionTimeoutMs = 3000,
} = {}) {
  if (!document || !EventSource || !url) throw new TypeError('A document, EventSource, and URL are required');
  const source = new EventSource(url, { withCredentials: true });
  let closed = false;
  let settled = false;
  let resolveConnected;
  const connected = new Promise(resolve => { resolveConnected = resolve; });
  const settle = value => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolveConnected(value);
  };
  const timer = setTimeout(() => settle(false), connectionTimeoutMs);
  timer.unref?.();

  function reset(reason) {
    const event = new CustomEvent('pagelove:stream-reset', {
      detail: { reason }, bubbles: true, composed: true, cancelable: true,
    });
    if (document.dispatchEvent(event)) location?.reload?.();
  }

  source.addEventListener('pagelove-connection', event => {
    pagelove?.setConnectionToken(event.data);
    settle(true);
  });
  source.addEventListener('mutation', event => {
    if (closed) return;
    let mutation;
    try {
      mutation = parse(event.data);
      if (!mutation?.method || !mutation.selector) throw new Error('Invalid mutation payload');
      const element = document.querySelector(mutation.selector);
      if (!element) throw new Error(`Mutation target not found: ${mutation.selector}`);
      const before = new CustomEvent('pagelove:mutation', {
        detail: { ...mutation, element }, bubbles: true, composed: true, cancelable: true,
      });
      if (!document.dispatchEvent(before)) return;
      const source = mutation.method === 'DELETE' ? element.parentElement : element;
      const apply = () => applyMutation(document, mutation);
      const result = pagelove?.applyRemote ? pagelove.applyRemote(apply) : apply();
      document.dispatchEvent(new CustomEvent('pagelove:mutation-applied', {
        detail: { ...mutation, element: result, source: result || source }, bubbles: true, composed: true,
      }));
    } catch (error) {
      reset(error.message);
    }
  });
  source.addEventListener('reset', event => reset(parseReset(event.data, Parser)));
  source.addEventListener('error', () => pagelove?.setConnectionToken(null));

  return {
    source, url, connected,
    close() {
      if (closed) return;
      closed = true;
      source.close();
      pagelove?.setConnectionToken(null);
      settle(false);
    },
  };
}

export async function connect(pagelove, options = {}) {
  const { connected, ...connection } = startStream({ ...options, pagelove });
  return await connected ? connection : null;
}
