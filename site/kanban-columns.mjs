import { propertySource } from './lib/schema-properties.mjs';
import { withoutSaving } from './lib/persistence-hold.mjs';

const board = document.getElementById('board');

function normalize(column) {
  // The current column is the card list itself. Older peers may still send
  // a scoped section with its own header, card wrapper and add button.
  if (!column.matches('section[itemprop~="column"]')) return;
  // Older tabs can still POST a column directly to the board.
  if (column.parentElement === board) {
    const columns = propertySource(board, 'column');
    if (columns) withoutSaving(board, () => columns.append(column));
  }
  const list = propertySource(column, 'card')
    ?? column.querySelector(':scope > .column-cards:not([data-contains], [data-source], [data-microdata-collection])')
    ?? document.createElement('div');
  const oldSource = list.getAttribute('data-source') === '#card';
  const oldCollection = list.getAttribute('data-microdata-collection') === 'card';
  if (!list.parentElement) {
    list.className = 'column-cards';
    list.setAttribute('data-contains', '#card');
    column.append(list);
  } else if (!list.hasAttribute('data-contains') || oldSource || oldCollection) {
    withoutSaving(list, () => {
      list.setAttribute('data-contains', '#card');
      if (oldSource) list.removeAttribute('data-source');
      if (oldCollection) list.removeAttribute('data-microdata-collection');
    });
  }
  for (const card of [...column.children].filter(child => child.matches('[itemtype~="urn:KanbanCard"]'))) {
    list.append(card);
  }
  const add = column.querySelector(':scope > button[commandfor="add-card-dialog"][command="show-modal"]');
  if (add && add.previousElementSibling !== list) add.before(list);
}

function normalizeAll() {
  for (const column of board.querySelectorAll('[itemtype~="urn:KanbanColumn"]')) normalize(column);
}

normalizeAll();
new MutationObserver(records => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches('[itemtype~="urn:KanbanColumn"]')) normalize(node);
      for (const column of node.querySelectorAll?.('[itemtype~="urn:KanbanColumn"]') ?? []) normalize(column);
      if (node.matches('[itemtype~="urn:KanbanCard"]')) {
        const column = node.closest('[itemtype~="urn:KanbanColumn"]');
        if (column) normalize(column);
      }
    }
  }
}).observe(board, { subtree: true, childList: true });
