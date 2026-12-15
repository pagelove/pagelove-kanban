const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

test('a local deletion persists after a streamed POST or PUT with ancestor-scoped grants', async t => {
  const { startPagelove } = await import('../site/lib/pagelove.mjs');
  const { applyMutation } = await import('../site/lib/sse.mjs');
  const page = new JSDOM('<main id="list" itemscope><article id="old" itemscope></article></main>').window.document;
  const previousCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = page.defaultView.CustomEvent;
  t.after(() => {
    globalThis.CustomEvent = previousCustomEvent;
    page.defaultView.close();
  });
  const capabilities = [
    '--cap', 'Allow: POST', 'Content-Range: selector=#list', '',
    '--cap', 'Allow: PUT, DELETE', 'Content-Range: selector=#list > article, #list > article > [itemprop="child"]', '',
    '--cap--', '',
  ].join('\r\n');
  const writes = [];
  const timers = new Set();
  const client = await startPagelove({
    document: page,
    MutationObserver: page.defaultView.MutationObserver,
    fetch: async (_url, request) => {
      if (request.method === 'OPTIONS') {
        return new Response(capabilities, { status: 207, headers: { 'Content-Type': 'multipart/mixed; boundary=cap' } });
      }
      writes.push([request.method, request.headers.Range]);
      return new Response(null, { status: 204 });
    },
    retryAfter(callback) { timers.add(callback); return callback; },
    cancelRetry(callback) { timers.delete(callback); },
  });
  const pending = [], saved = [];
  page.addEventListener('pagelove:pending', event => pending.push(event.detail.element.id));
  page.addEventListener('pagelove:saved', event => saved.push(event.detail.element.id));
  try {
    const posted = client.applyRemote(() => applyMutation(page, {
      method: 'POST', selector: '#list', placement: 'append',
      body: '<article id="new" itemscope><span id="nested" itemprop="child">First</span></article>',
    }));
    const replaced = client.applyRemote(() => applyMutation(page, {
      method: 'PUT', selector: '#old', body: '<article id="old" itemscope>Updated</article>',
    }));
    await client.flush();
    assert.deepEqual(writes, []);

    posted.firstElementChild.remove();
    posted.remove();
    replaced.remove();
    await Promise.resolve(); // Deliver the MutationObserver batch, then expire the removal grace period.
    for (const callback of timers) callback();
    await client.flush();
    const ids = ['nested', 'new', 'old'];
    assert.deepEqual(writes, ids.map(id => ['DELETE', 'selector=#' + id]));
    assert.deepEqual(pending, ids);
    assert.deepEqual(saved, ids);
  } finally {
    client.stop();
  }
});
