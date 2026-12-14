function idSelector(id, doc) {
  if (/^[a-zA-Z_][\w-]*$/.test(id)) return '#' + id;
  const escape = doc.defaultView?.CSS?.escape ?? globalThis.CSS?.escape;
  if (escape) return '#' + escape(id);
  return '#' + Array.from(id, char => `\\${char.codePointAt(0).toString(16)} `).join('');
}

// Use an ID when possible and a structural selector for an unaddressed item.
export function selectorFor(element) {
  const path = [];
  for (let node = element; node?.tagName; node = node.parentElement) {
    const id = node.getAttribute('id');
    if (id && (!node.isConnected || node.ownerDocument.getElementById(id) === node)) {
      path.unshift(idSelector(id, node.ownerDocument));
      break;
    }
    if (node === node.ownerDocument.documentElement) {
      path.unshift(':root');
      break;
    }
    let position = 1;
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.tagName === node.tagName) position++;
    }
    path.unshift(`${node.localName}:nth-of-type(${position})`);
  }
  return path.join(' > ');
}
