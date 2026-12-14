const SCHEMA = 'https://pagelove.org/Schema';
const PROPERTY = 'https://pagelove.org/Property';
const templateOwners = new WeakMap();

export class SchemaValidationError extends TypeError {
  constructor(type, property, check, message, cause) {
    super(`[${type}].${property}: ${message}`, { cause });
    this.name = 'SchemaValidationError';
    this.type = type;
    this.property = property;
    this.check = check;
    this.reason = message;
  }
}

// Compare the local property name literally so each scope can reuse the same wrapper declaration.
export function propertySource(scope, name) {
  const children = [...scope.children];
  const fragment = `#${name}`;
  const wrapper = children.find(child => child.getAttribute('data-contains') === fragment);
  if (wrapper) return wrapper;

  const older = children.filter(child => !child.hasAttribute('data-contains'));
  return older.find(child => child.getAttribute('data-source') === fragment)
    ?? older.find(child => !child.hasAttribute('data-source')
      && child.getAttribute('data-microdata-collection') === name);
}

// A property template can refer to siblings in its own clone or in the tree
// it is being prepared for. A standalone item only sees its own tree.
export function stagePropertyTemplate(root, owner) {
  const fragment = root.ownerDocument.createDocumentFragment();
  fragment.append(root);
  templateOwners.set(fragment, owner);
}

function referencedElement(scope, id) {
  for (let tree = scope.getRootNode(); tree; tree = templateOwners.get(tree)?.getRootNode()) {
    if (tree.getElementById) {
      const element = tree.getElementById(id);
      if (element) return element;
    } else {
      if (tree.id === id) return tree;
      const element = [...tree.querySelectorAll('[id]')].find(node => node.id === id);
      if (element) return element;
    }
  }
}

export function propertyElements(scope, name) {
  const properties = new Set(
    [...scope.querySelectorAll('[itemprop]')].filter((element) =>
      element.parentElement?.closest('[itemscope]') === scope,
    ),
  );

  for (const id of scope.getAttribute('itemref')?.split(/\s+/).filter(Boolean) ?? []) {
    const referenced = referencedElement(scope, id);
    if (!referenced) continue;
    if (referenced.hasAttribute('itemprop')) properties.add(referenced);
    if (referenced.hasAttribute('itemscope')) continue;
    for (const element of referenced.querySelectorAll('[itemprop]')) {
      let parent = element.parentElement;
      while (parent && parent !== referenced && !parent.hasAttribute('itemscope')) {
        parent = parent.parentElement;
      }
      if (parent === referenced) properties.add(element);
    }
  }

  return [...properties].filter((element) =>
    name === undefined || element.getAttribute('itemprop').split(/\s+/).includes(name),
  );
}

export function scalar(scope, name) {
  const element = propertyElements(scope, name)[0];
  if (!element) return undefined;
  return element.tagName === 'META' ? element.getAttribute('content') : element.textContent;
}

export function* schemaDeclarations(document) {
  for (const schema of document.querySelectorAll(`[itemscope][itemtype~="${SCHEMA}"]`)) {
    const type = scalar(schema, 'type');
    if (type) yield [type, schema];
  }
}

export function schemaByType(type, document) {
  if (!type) return;
  for (const [declared, schema] of schemaDeclarations(document)) {
    if (declared === type) return schema;
  }
}

export function schemaForItem(scope, document = scope.ownerDocument) {
  for (const type of scope.getAttribute('itemtype')?.split(/\s+/) ?? []) {
    const schema = schemaByType(type, document);
    if (schema) return { type, schema };
  }
}

// Derived from the current document so schema edits and remote replacements are visible.
export function schemaProperties(scope) {
  return propertiesOfSchema(schemaForItem(scope)?.schema);
}

export function* schemaLineage(schema, { rejectCycles = true } = {}) {
  if (!schema) return;
  const ownerType = scalar(schema, 'type');
  const seen = new Set();
  while (schema) {
    if (seen.has(schema)) {
      if (!rejectCycles) return;
      throw new SchemaValidationError(ownerType, 'parent', 'parent', 'schema inheritance cycle');
    }
    seen.add(schema);
    yield schema;
    schema = schemaByType(scalar(schema, 'parent'), schema.ownerDocument);
  }
}

export function propertiesOfSchema(schema) {
  const properties = new Map();
  if (!schema) return properties;
  const ownerType = scalar(schema, 'type');
  for (const declaration of schemaLineage(schema)) {
    const declaredType = scalar(declaration, 'type');
    for (const definition of propertyElements(declaration, 'property')) {
      if (!definition.matches(`[itemscope][itemtype~="${PROPERTY}"]`)) continue;
      const name = scalar(definition, 'name');
      if (!name || properties.has(name)) continue;
      const cardinality = scalar(definition, 'cardinality') || '0..n';
      if (!/^[01]\.\.[1n]$/.test(cardinality)) {
        throw new SchemaValidationError(ownerType, name, 'cardinality', `invalid cardinality ${cardinality}`);
      }
      properties.set(name, {
        ownerType, declaredType, name, definition, type: scalar(definition, 'type'), cardinality,
        min: Number(cardinality[0]), max: cardinality.endsWith('n') ? Infinity : 1,
      });
    }
  }
  return properties;
}

export function checkCount(property, count) {
  if (property && (count < property.min || count > property.max)) {
    throw new SchemaValidationError(property.ownerType, property.name, 'cardinality',
      `expected ${property.cardinality} values, received ${count}`);
  }
}

export function checkPropertyElements(property, elements) {
  checkCount(property, elements.length);
  if (!property.type || !elements.length) return;
  for (const element of elements) {
    const valid = element.hasAttribute('itemscope')
      ? element.getAttribute('itemtype')?.split(/\s+/).includes(property.type)
      : !schemaByType(property.type, element.ownerDocument);
    if (!valid) {
      throw new SchemaValidationError(property.ownerType, property.name, 'type', `expected a ${property.type} item`);
    }
  }
}

// Count the completed subtree, including nested items already present in a template.
export function validateItem(scope, seen = new Set(), validateScalar) {
  if (seen.has(scope)) return;
  seen.add(scope);
  const elements = propertyElements(scope);
  for (const property of schemaProperties(scope).values()) {
    const matches = elements.filter(el => el.getAttribute('itemprop').split(/\s+/).includes(property.name));
    checkPropertyElements(property, matches);
    if (validateScalar) {
      for (const element of matches) {
        if (!element.hasAttribute('itemscope')) validateScalar(property, element);
      }
    }
  }
  for (const element of elements) {
    if (element.hasAttribute('itemscope')) validateItem(element, seen, validateScalar);
  }
}

// Compute ownership at the proposed destination without disturbing focus or emitting mutations.
export function validateTransfer(item, newParent = null) {
  if (newParent === item.parentElement) return;
  const doc = item.ownerDocument;
  const referrers = [...doc.querySelectorAll('[itemscope][itemref]')];
  const owners = new Set([item.parentElement?.closest('[itemscope]'), newParent?.closest('[itemscope]'), ...referrers]);
  const moving = [item];
  if (referrers.length || !item.hasAttribute('itemscope')) moving.push(...item.querySelectorAll('[itemprop]'));
  for (const owner of owners) {
    if (!owner || item.contains(owner)) continue;
    const before = new Set(propertyElements(owner));
    const references = new Set((owner.getAttribute('itemref') || '').split(/\s+/).filter(Boolean)
      .map(id => doc.getElementById(id)));
    function ownsAfter(element) {
      if (!newParent) return false;
      if (references.has(element)) return true;
      for (let node = element; node;) {
        node = node === item ? newParent : node.parentElement;
        if (node?.hasAttribute('itemscope')) return node === owner;
        if (node && references.has(node)) return true;
      }
      return false;
    }
    const deltas = new Map();
    for (const element of moving) {
      const delta = Number(ownsAfter(element)) - Number(before.has(element));
      if (!delta) continue;
      for (const name of element.getAttribute('itemprop')?.split(/\s+/).filter(Boolean) ?? []) {
        deltas.set(name, (deltas.get(name) || 0) + delta);
      }
    }
    if (!deltas.size) continue;
    const properties = schemaProperties(owner);
    for (const [name, delta] of deltas) {
      checkCount(properties.get(name), propertyElements(owner, name).length + delta);
    }
  }
}
