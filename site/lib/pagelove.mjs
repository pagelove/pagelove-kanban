// Persist edits to microdata fragments on a server that advertises Pagelove's
// selector-range write protocol. This module has no client-library dependency.

import { isHeld, releaseHandlers } from './persistence-hold.mjs';
import { selectorFor } from './element-selector.mjs';
export { pageloveHold, pageloveRelease } from './persistence-hold.mjs';

function methods(value = '') {
  return new Set(value.split(',').map((method) => method.trim().toUpperCase()).filter(Boolean));
}

function capabilities(response, body) {
  const type = response.headers.get('content-type') || '';
  if (response.status === 207 && /multipart\/mixed/i.test(type)) {
    const match = /(?:^|;)\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type);
    const boundary = match?.[1] || match?.[2];
    if (!boundary) return null;
    const parts = [];
    for (const chunk of body.split(`--${boundary}`).slice(1)) {
      if (chunk.startsWith('--')) break;
      const headers = new Map();
      for (const line of chunk.trim().split(/\r?\n/)) {
        if (!line.trim()) break;
        const colon = line.indexOf(':');
        if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
      }
      if (headers.has('allow')) {
        const selector = /^selector(?:=|\s+)(.+)$/i.exec(headers.get('content-range') || '')?.[1];
        parts.push({ selector, allow: methods(headers.get('allow')) });
      }
    }
    return parts;
  }
  if (response.status !== 204 && response.status !== 200) return null;
  const ranges = response.headers.get('accept-ranges') || '';
  const vary = response.headers.get('vary') || '';
  if (!ranges.split(',').some((unit) => unit.trim().toLowerCase() === 'selector')
    && !(/authorization/i.test(vary) && /accept/i.test(vary))) return null;
  return [{ allow: methods(response.headers.get('allow') || '') }];
}

function microdataElements(document) {
  return new Set([...document.querySelectorAll('[itemscope]'), ...document.querySelectorAll('[itemprop]')]);
}

function carriesMicrodata(element) {
  return element.nodeType === 1 && (element.matches('[itemscope], [itemprop]') ||
    Boolean(element.querySelector('[itemprop]')));
}

export async function startPagelove({
  document = globalThis.document,
  fetch = globalThis.fetch,
  MutationObserver = globalThis.MutationObserver,
  retryAfter = globalThis.setTimeout,
  cancelRetry = globalThis.clearTimeout,
} = {}) {
  if (!document || !fetch || !MutationObserver) throw new TypeError('A document, fetch, and MutationObserver are required');
  const url = document.URL || globalThis.location?.href;
  const options = await fetch(url, { method: 'OPTIONS', headers: { Accept: 'multipart/mixed' }, credentials: 'same-origin' });
  const grants = options.ok ? capabilities(options, options.status === 207 ? await options.text() : '') : null;
  const editable = new Map();
  const defaultGrant = grants?.find((grant) => !grant.selector)?.allow;
  if (grants) {
    for (const element of microdataElements(document)) {
      if (defaultGrant) editable.set(element, { selector: selectorFor(element), allow: defaultGrant });
    }
    for (const grant of grants.filter((part) => part.selector)) {
      let matches;
      try { matches = document.querySelectorAll(grant.selector); }
      catch { continue; }
      for (const element of matches) {
        if (!carriesMicrodata(element)) continue;
        const allow = new Set([...(editable.get(element)?.allow ?? []), ...grant.allow]);
        editable.set(element, { selector: selectorFor(element), allow });
      }
    }
  }

  function grantFor(element) {
    if (editable.has(element)) return editable.get(element);
    let allow = defaultGrant;
    for (const grant of grants ?? []) {
      if (!grant.selector) continue;
      try {
        if (element.matches?.(grant.selector)) allow = new Set([...(allow ?? []), ...grant.allow]);
      } catch { /* An invalid server selector cannot grant an operation. */ }
    }
    if (!allow) return null;
    const entry = { selector: selectorFor(element), allow };
    editable.set(element, entry);
    return entry;
  }
  function permits(element, method) {
    return grantFor(element)?.allow.has(method) ?? false;
  }
  const pending = [];
  const pendingPuts = new Set();
  let connectionToken = null;
  let active = null;
  let stopped = false;
  let retryTimer = null;
  function queuePut(target) {
    if (isHeld(target)) return null;
    let node = target?.nodeType === 3 ? target.parentElement : target;
    while (node && !permits(node, 'PUT')) node = node.parentElement;
    if (node && !pendingPuts.has(node)) {
      pendingPuts.add(node);
      const operation = { method: 'PUT', element: node, source: node, selector: grantFor(node).selector };
      pending.push(operation);
      announce('pagelove:pending', operation);
    }
    return node;
  }
  function queueOperation(method, element, headers, source = element, details = {}) {
    const operation = { method, element, headers, source, ...details };
    pending.push(operation);
    announce('pagelove:pending', operation);
  }
  function placementFor(element, parent) {
    if (!element.nextElementSibling) return { anchor: parent, placement: 'append' };
    if (!element.previousElementSibling) return { anchor: parent, placement: 'prepend' };
    if (element.nextElementSibling.id) return { anchor: element.nextElementSibling, placement: 'before' };
    if (element.previousElementSibling.id) return { anchor: element.previousElementSibling, placement: 'after' };
    // Moving this element does not change a different tag's nth-of-type selector.
    if (element.nextElementSibling.tagName !== element.tagName) {
      return { anchor: element.nextElementSibling, placement: 'before' };
    }
    return null;
  }
  function destinationFor(element, parent) {
    const placementInfo = placementFor(element, parent);
    if (!placementInfo) return null;
    const { anchor, placement } = placementInfo;
    return `selector=${selectorFor(anchor)}; placement=${placement}`;
  }
  async function refreshEtag(element) {
    if (!element) return false;
    try {
      const freshUrl = new URL(url);
      freshUrl.searchParams.set('cb', String(Date.now()));
      const response = await fetch(freshUrl.href, {
        headers: { Range: `selector=${selectorFor(element)}` },
        credentials: 'same-origin',
      });
      const etag = response.headers?.get('etag');
      if (!response.ok || !etag) return false;
      element.etag = etag;
      return true;
    } catch {
      return false;
    }
  }
  const pendingMoves = new Map();
  let moveTimer = null;
  function queueMove(element, oldParent, newParent) {
    const destination = destinationFor(element, newParent);
    if (destination && defaultGrant?.has('MOVE') && permits(element, 'DELETE') && permits(newParent, 'POST')) {
      pendingMoves.set(element, { element, destination, oldParent, newParent });
      if (moveTimer) cancelRetry(moveTimer);
      moveTimer = retryAfter(() => {
        moveTimer = null;
        if (stopped) {
          pendingMoves.clear();
          return;
        }
        const moves = [...pendingMoves.values()];
        pendingMoves.clear();
        for (const move of moves) {
          queueOperation('MOVE', move.element, {
            Range: `selector=${grantFor(move.element).selector}`,
            Destination: new URL(url).pathname,
            'Destination-Range': move.destination,
          }, move.element, { oldParent: move.oldParent, newParent: move.newParent });
        }
        schedule();
      }, 75);
    } else {
      pendingMoves.delete(element);
      queuePut(oldParent);
      if (newParent !== oldParent) queuePut(newParent);
    }
  }
  function announce(type, detail) {
    if (typeof CustomEvent === 'function') document.dispatchEvent(new CustomEvent(type, { detail }));
  }
  function report(error, operation) {
    if (typeof CustomEvent === 'function') {
      if (operation) Object.assign(error, { source: operation.source, element: operation.element, method: operation.method });
      announce('pagelove:error', error);
    }
    else console.error(error);
  }
  function schedule() {
    if (pending.length && !retryTimer) queueMicrotask(() => controller.flush().catch(() => {}));
  }
  const controller = {
    setConnectionToken(token) {
      connectionToken = token || null;
    },
    applyRemote(change) {
      const localRecords = observer?.takeRecords?.() ?? [];
      if (localRecords.length) handleMutations(localRecords);
      try {
        const result = change();
        // Record this visitor's grants for remotely added or replaced elements
        // while they are still in the page. A later local removal is checked
        // after the element has left the page, when a selector grant such as
        // `#list > [itemtype~='urn:Item']` can no longer match it.
        if (grants && result?.nodeType === 1 && result.isConnected) {
          for (const element of [result, ...result.querySelectorAll('[itemscope], [itemprop]')]) grantFor(element);
        }
        return result;
      }
      finally { observer?.takeRecords?.(); }
    },
    get editable() {
      return [...editable.values()].some(({ allow }) =>
        ['PUT', 'POST', 'DELETE', 'MOVE'].some((method) => allow.has(method)));
    },
    async flush() {
      if (active) return active;
      active = (async () => {
        while (pending.length && !stopped) {
          const operation = pending.shift();
          const { method, element } = operation;
          if (method === 'PUT') pendingPuts.delete(element);
          try {
            const headers = method === 'PUT'
              ? { Range: `selector=${operation.selector}`, 'Content-Type': 'text/html' }
              : { ...operation.headers };
            // Write precondition: when the element carries an ETag (recorded
            // from a previous save or from the mutation stream), a PUT writes
            // only on top of that version, so a concurrent writer's change is
            // not silently overwritten. MOVE and DELETE carry no precondition:
            // the server applies a MOVE against the latest stored version, and
            // neither can lose another visitor's field edits.
            if (method === 'PUT' && element.etag) headers['If-Match'] = element.etag;
            if (connectionToken) headers['Pagelove-Connection'] = connectionToken;
            const response = await fetch(url, {
              method,
              headers,
              ...(method === 'PUT' || method === 'POST' ? { body: element.outerHTML } : {}),
              credentials: 'same-origin',
            });
            if (!response.ok) {
              const error = new Error(`Pagelove ${method} failed: ${response.status}`);
              error.status = response.status;
              throw error;
            }
            // PUT, POST, and MOVE responses carry the element's new version
            // tag — record it as the next write's precondition.
            if (method === 'PUT' || method === 'POST' || method === 'MOVE') {
              const etag = response.headers?.get('etag');
              if (etag) element.etag = etag;
            }
            if (typeof CustomEvent === 'function') {
              document.dispatchEvent(new CustomEvent('pagelove:saved', { detail: { ...operation, response } }));
            }
          } catch (error) {
            if (method === 'MOVE' && [401, 403, 404].includes(error.status) && operation.newParent) {
              const newTarget = queuePut(operation.newParent);
              const oldTarget = operation.oldParent === operation.newParent ? newTarget : queuePut(operation.oldParent);
              const newTargetReady = await refreshEtag(newTarget);
              const oldTargetReady = oldTarget === newTarget || await refreshEtag(oldTarget);
              if (newTargetReady && oldTargetReady) continue;
            }
            if (error.status === 412) {
              // Conflict: another visitor wrote this element first. Retrying
              // with a stale ETag fails again, so drop the operation; the
              // mutation stream delivers the current version.
              report(error, operation);
              continue;
            }
            operation.retries = (operation.retries || 0) + 1;
            report(error, operation);
            if (operation.retries > 5) continue;
            pending.unshift(operation);
            if (method === 'PUT') pendingPuts.add(element);
            const delay = 1000 * 2 ** (operation.retries - 1);
            if (!retryTimer) retryTimer = retryAfter(() => {
              retryTimer = null;
              if (!stopped) controller.flush().catch(() => {});
            }, delay);
            throw error;
          }
        }
      })();
      try { return await active; }
      finally { active = null; }
    },
    stop() {
      stopped = true;
      releaseHandlers.delete(releaseHandler);
      if (retryTimer) cancelRetry(retryTimer);
      if (moveTimer) cancelRetry(moveTimer);
      pending.length = 0;
      pendingPuts.clear();
      pendingMoves.clear();
      observer?.disconnect();
      document.removeEventListener?.('input', onInput);
      document.removeEventListener?.('change', onInput);
    },
  };

  function onInput(event) {
    const target = event.target;
    if (!queuePut(target)) return;
    if (target?.tagName === 'INPUT' && target.type !== 'file') {
      if (target.type === 'checkbox' || target.type === 'radio') {
        if (target.checked) target.setAttribute('checked', '');
        else target.removeAttribute('checked');
      } else target.setAttribute('value', target.value);
    }
    if (target?.tagName === 'TEXTAREA') target.textContent = target.value;
    if (target?.tagName === 'SELECT') {
      for (const option of target.options) {
        if (option.selected) option.setAttribute('selected', '');
        else option.removeAttribute('selected');
      }
    }
    schedule();
  }
  let observer;
  let handleMutations;
  const releaseHandler = {
    drain() {
      const records = observer?.takeRecords?.() ?? [];
      if (records.length) handleMutations(records);
    },
    save(element) {
      if (queuePut(element)) schedule();
    },
  };
  if (controller.editable && grants) {
    const pendingRemovals = new Map();
    let removalTimer = null;
    handleMutations = (records) => {
      const removed = new Map();
      const added = new Map();
      const contentTargets = [];
      for (const record of records) {
        if (isHeld(record.target)) continue;
        if (record.type !== 'childList') {
          contentTargets.push(record.target);
          continue;
        }
        let structural = false;
        for (const node of record.removedNodes ?? []) {
          if (!carriesMicrodata(node)) continue;
          removed.set(node, record.target);
          structural = true;
        }
        for (const node of record.addedNodes ?? []) {
          if (!carriesMicrodata(node)) continue;
          added.set(node, record.target);
          structural = true;
        }
        if (!structural) contentTargets.push(record.target);
      }
      for (const [node, oldParent] of removed) {
        const newParent = added.get(node);
        if (newParent) {
          pendingRemovals.delete(node);
          added.delete(node);
          queueMove(node, oldParent, newParent);
        } else if (permits(node, 'DELETE')) {
          pendingMoves.delete(node);
          pendingRemovals.set(node, oldParent);
        } else {
          queuePut(oldParent);
        }
      }
      for (const [node, parent] of added) {
        const oldParent = pendingRemovals.get(node);
        pendingRemovals.delete(node);
        if (oldParent) {
          queueMove(node, oldParent, parent);
          continue;
        }
        const destination = destinationFor(node, parent);
        if (destination && permits(parent, 'POST')) {
          grantFor(node);
          queueOperation('POST', node, {
            Range: destination,
            'Content-Type': 'text/html',
          });
        } else {
          queuePut(parent);
        }
      }
      for (const target of contentTargets) {
        let node = target?.nodeType === 3 ? target.parentElement : target;
        let coveredByPost = false;
        while (node) {
          if (added.has(node)) {
            coveredByPost = true;
            break;
          }
          node = node.parentElement;
        }
        if (!coveredByPost) queuePut(target);
      }
      if (removalTimer) cancelRetry(removalTimer);
      removalTimer = null;
      if (pendingRemovals.size) {
        removalTimer = retryAfter(() => {
          removalTimer = null;
          if (stopped) {
            pendingRemovals.clear();
            return;
          }
          const removals = [...pendingRemovals];
          pendingRemovals.clear();
          for (const [node, oldParent] of removals) {
            queueOperation('DELETE', node, { Range: `selector=${grantFor(node).selector}` }, oldParent);
          }
          schedule();
        }, 50);
      }
      schedule();
    };
    observer = new MutationObserver(handleMutations);
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    releaseHandlers.add(releaseHandler);
    document.addEventListener?.('input', onInput);
    document.addEventListener?.('change', onInput);
  }
  return controller;
}

// Importing the module starts discovery for the current page.
export const ready = typeof window === 'undefined' ? Promise.resolve(null)
  : new Promise((resolve) => {
    if (document.readyState !== 'loading') resolve();
    else document.addEventListener('DOMContentLoaded', resolve, { once: true });
  }).then(() => startPagelove());
