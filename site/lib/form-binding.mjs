import { schemaByType, schemaForItem } from './schema-properties.mjs';

function bindingType(expression) {
  const hash = expression.lastIndexOf('#');
  return hash < 0 ? expression : expression.slice(0, hash);
}

// Ordinary submission URLs belong to the browser. A dialog opts in by naming a schema.
export function formDeclaration(form) {
  if (form?.localName !== 'form') return null;
  const action = form.getAttribute('action')?.trim();
  const method = form.getAttribute('method')?.toLowerCase();
  if (action && method !== 'get' && form.closest('dialog')) {
    const type = bindingType(action);
    if (schemaByType(type, form.ownerDocument)) return { value: action, type, method };
    // A schema's own URL may already have a fragment.
    if (type !== action && schemaByType(action, form.ownerDocument)) return { value: action, type: action, method };
  }
  const legacy = form.getAttribute('data-microdata-bind');
  return legacy === null ? null : { value: legacy, method, legacy: true };
}

export function boundFormIn(dialog) {
  return [...dialog.querySelectorAll('form[action], form[data-microdata-bind]')].find(formDeclaration);
}

export function formBinding(form, declaration = formDeclaration(form)) {
  if (!declaration) return null;
  const { type, property } = parseBinding(declaration.value, declaration.type);
  const { method, legacy } = declaration;
  let mode = 'edit';
  if (method === 'post') {
    if (!property) throw new TypeError('A POST action must name the property to append to.');
    mode = 'append';
  } else if (legacy && !method) {
    mode = 'legacy';
  } else if (method && method !== 'put' && method !== 'dialog') {
    throw new TypeError(`Unsupported microdata form method: ${method}`);
  }
  return { type, property, mode };
}

export function parseBinding(value, declaredType) {
  const expression = value?.trim() ?? '';
  const type = declaredType ?? bindingType(expression);
  const property = expression === type ? null : expression.slice(type.length + 1);
  if (!type || property === '') {
    throw new TypeError(`Invalid microdata form binding: ${expression}`);
  }
  return { type, property };
}

function elementsWithId(document, id) {
  const escape = document.defaultView?.CSS?.escape;
  return escape ? document.querySelectorAll(`#${escape(id)}`)
    : [...document.querySelectorAll('[id]')].filter(element => element.id === id);
}

function requireItemType(scope, type) {
  if (!scope.hasAttribute('itemscope') || !scope.getAttribute('itemtype')?.split(/\s+/).includes(type)) {
    throw new TypeError(`Selected scope is not a ${type}`);
  }
  return scope;
}

export function invokerScope(button, type) {
  const override = button.getAttribute('data-scope') ?? button.getAttribute('data-microdata-target');
  if (override !== null) {
    if (!/^#[^\s]+$/.test(override)) throw new TypeError(`Expected an item ID such as #board in data-scope: ${override}`);
    const matches = elementsWithId(button.ownerDocument, override.slice(1));
    if (matches.length !== 1) throw new Error(`Expected one microdata target for ${override}; found ${matches.length}`);
    return requireItemType(matches[0], type);
  }
  for (let scope = button.closest('[itemscope][itemtype]'); scope; scope = scope.parentElement?.closest('[itemscope][itemtype]')) {
    if (schemaForItem(scope)) return requireItemType(scope, type);
  }
  throw new Error('No enclosing item with a declared schema. Use data-scope to select the item.');
}

export function currentItem(target, document) {
  if (!target) return null;
  if (target.id) return document.getElementById(target.id);
  return document.contains(target.scope) ? target.scope : null;
}

export function scopeFor(form, type, document, invokerTarget) {
  let candidates;
  if (invokerTarget !== undefined) {
    const item = currentItem(invokerTarget, document);
    if (!item) throw new Error('No item selected for this dialog');
    candidates = invokerTarget.id ? elementsWithId(document, invokerTarget.id) : [item];
  } else {
    const selector = form.querySelector('[data-microdata-scope]')?.value ?? form.getAttribute('data-microdata-scope');
    candidates = selector ? [...document.querySelectorAll(selector)]
      : [...document.querySelectorAll('[itemscope][itemtype]')].filter(scope =>
        scope.getAttribute('itemtype')?.split(/\s+/).includes(type));
  }
  if (candidates.length !== 1) {
    throw new Error(`Expected one microdata scope for ${type}; found ${candidates.length}`);
  }
  return requireItemType(candidates[0], type);
}
