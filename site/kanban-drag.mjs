import { propertySource, validateTransfer } from './lib/schema-properties.mjs';

// Dragging and keyboard shortcuts rearrange DOM nodes; pagelove.mjs observes and persists the moves.
const board = document.getElementById('board');
const columnType = '[itemtype~="urn:KanbanColumn"]';
const columnSection = `section.board-column, section${columnType}`;

function columnAt(target) {
  const section = target.closest(columnSection);
  return section?.matches(columnType) ? section : section?.querySelector(`:scope > ${columnType}`);
}
let draggedColumn = null;
let draggedColumnImage = null;
let draggedCard = null;
let lastColumnPlacement = null;

function canMoveCard(card, destination) {
  try {
    validateTransfer(card, destination);
    return true;
  } catch (error) {
    document.dispatchEvent(new CustomEvent('microdata:moveerror', { detail: { error, source: card } }));
    return false;
  }
}

board.addEventListener('dragstart', event => {
  const card = event.target.closest('[itemtype~="urn:KanbanCard"]');
  if (card) {
    draggedCard = card;
    event.dataTransfer.setData('text/plain', card.id);
    event.dataTransfer.effectAllowed = 'move';
    return;
  }

  const handle = event.target.closest('.column-drag-handle');
  if (handle) {
    const column = handle.closest(columnSection);
    if (!column) return;

    draggedColumn = column;
    event.dataTransfer.setData('text/plain', 'column:' + column.id);
    event.dataTransfer.effectAllowed = 'move';

    // Use a snapshot of the whole column as the drag image.
    const rect = column.getBoundingClientRect();
    const offsetX = event.clientX - rect.left;
    const offsetY = event.clientY - rect.top;
    draggedColumnImage = column.cloneNode(true);
    for (const element of [draggedColumnImage, ...draggedColumnImage.querySelectorAll('*')]) {
      for (const attribute of ['id', 'itemscope', 'itemtype', 'itemprop', 'itemid', 'itemref', 'data-scope']) {
        element.removeAttribute(attribute);
      }
    }
    draggedColumnImage.setAttribute('aria-hidden', 'true');
    draggedColumnImage.style.position = 'fixed';
    draggedColumnImage.style.left = '-9999px';
    draggedColumnImage.style.top = '0';
    draggedColumnImage.style.width = rect.width + 'px';
    draggedColumnImage.style.opacity = '0.85';
    document.body.appendChild(draggedColumnImage);
    event.dataTransfer.setDragImage(draggedColumnImage, offsetX, offsetY);
  }
});

board.addEventListener('dragend', event => {
  if (draggedColumnImage) {
    draggedColumnImage.remove();
    draggedColumnImage = null;
  }
  draggedColumn = null;
  draggedCard = null;
  lastColumnPlacement = null;
});

board.addEventListener('dragover', event => {
  if (draggedColumn) {
    event.preventDefault();
    const columns = [...board.querySelectorAll(columnSection)]
      .filter(c => c !== draggedColumn);
    if (columns.length === 0) return;

    let target = null;
    let after = false;
    for (const col of columns) {
      const rect = col.getBoundingClientRect();
      if (event.clientX < rect.left + rect.width / 2) {
        target = col;
        after = false;
        break;
      }
      target = col;
      after = true;
    }

    if (target) {
      const placement = `${target.id}:${after ? 'after' : 'before'}`;
      if (placement !== lastColumnPlacement) {
        lastColumnPlacement = placement;
        if (after) target.after(draggedColumn);
        else target.before(draggedColumn);
      }
    }
    return;
  }

  const column = columnAt(event.target);
  if (column) event.preventDefault();
});

board.addEventListener('drop', event => {
  const data = event.dataTransfer.getData('text/plain');

  if (data.startsWith('column:')) {
    event.preventDefault();
    return;
  }

  const column = columnAt(event.target);
  const card = document.getElementById(data);
  if (!column || !card || !board.contains(card)) return;
  event.preventDefault();
  const destination = propertySource(column, 'card') ?? column;
  if (!canMoveCard(card, destination)) return;
  const anchor = event.target.closest('[itemtype~="urn:KanbanCard"]');
  if (anchor && anchor !== card) anchor.before(card);
  else destination.append(card);
});

board.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.altKey || event.metaKey)
    || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  const card = event.target.closest('[itemtype~="urn:KanbanCard"]');
  if (!card || !board.contains(card)) return;

  const currentColumn = card.closest('[itemtype~="urn:KanbanColumn"]');
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    const list = propertySource(currentColumn, 'card') ?? currentColumn;
    const cards = [...list.querySelectorAll(':scope > [itemtype~="urn:KanbanCard"]')];
    const currentIndex = cards.indexOf(card);
    if (currentIndex < 0 || cards.length < 2) return;

    event.preventDefault();
    if (event.key === 'ArrowDown') {
      if (currentIndex === cards.length - 1) cards[0].before(card);
      else cards[currentIndex + 1].after(card);
    } else {
      if (currentIndex === 0) cards[cards.length - 1].after(card);
      else cards[currentIndex - 1].before(card);
    }
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return;
  }

  const columns = [...board.querySelectorAll('[itemtype~="urn:KanbanColumn"]')];
  const currentIndex = columns.indexOf(currentColumn);
  if (currentIndex < 0 || columns.length < 2) return;

  const direction = event.key === 'ArrowRight' ? 1 : -1;
  const destination = columns[(currentIndex + direction + columns.length) % columns.length];
  if (destination === currentColumn) return;

  event.preventDefault();
  const list = propertySource(destination, 'card') ?? destination;
  if (!canMoveCard(card, list)) return;
  list.append(card);
  card.focus({ preventScroll: true });
  card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});

board.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.altKey || event.metaKey) || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  if (event.target.closest('[itemtype~="urn:KanbanCard"]') || !event.target.closest('header')) return;
  const column = event.target.closest(columnSection);
  if (!column) return;

  const columns = [...board.querySelectorAll(columnSection)];
  const currentIndex = columns.indexOf(column);
  if (currentIndex < 0 || columns.length < 2) return;

  event.preventDefault();
  if (event.key === 'ArrowRight') {
    if (currentIndex === columns.length - 1) columns[0].before(column);
    else columns[currentIndex + 1].after(column);
  } else {
    if (currentIndex === 0) columns[columns.length - 1].after(column);
    else columns[currentIndex - 1].before(column);
  }

  const heading = column.querySelector(':scope > header > h2');
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});
