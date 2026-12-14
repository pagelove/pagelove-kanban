import { randomUUID as createUUID } from './uuid.mjs';
import {
  checkCount, checkPropertyElements, propertiesOfSchema, propertyElements, propertySource,
  schemaByType, schemaForItem, schemaProperties, stagePropertyTemplate, validateItem,
} from './schema-properties.mjs';

const registeredTypes = new Map();
const proxies = new WeakMap();
const scopeValues = new WeakMap();
const scopeValueWrappers = new WeakMap();
const arrayValues = new WeakMap();
const declaredArrays = new WeakMap();
let writeValidator = (_, __, value) => value;
let readTransformer = (_, __, value) => value;

export function setMicrodataWriteValidator(validator) {
  if (typeof validator !== 'function') throw new TypeError('Write validator must be a function');
  writeValidator = validator;
}

export function validateMicrodataWrite(scope, name, value, options = {}) {
  return writeValidator(scope, name, value, options);
}

export function setMicrodataReadTransformer(transformer) {
  if (typeof transformer !== 'function') throw new TypeError('Read transformer must be a function');
  readTransformer = transformer;
}

export class HTMLMicrodataElement extends HTMLElement {
  constructor(element) {
    return element;
  }

  static [Symbol.hasInstance](element) {
    if (!(element instanceof HTMLElement) || !element.hasAttribute('itemscope')) return false;
    if (this === HTMLMicrodataElement) return true;
    return element.getAttribute('itemtype')?.split(/\s+/).includes(`javascript:${this.name}`) ?? false;
  }
}

export function registerMicrodataType(Type) {
  if (typeof Type !== 'function' || !HTMLMicrodataElement.prototype.isPrototypeOf(Type.prototype)) {
    throw new TypeError('Microdata types must extend HTMLMicrodataElement');
  }
  const itemtype = `javascript:${Type.name}`;
  registeredTypes.set(itemtype, Type);
  for (const scope of document.querySelectorAll('[itemscope]')) {
    if (scope.getAttribute('itemtype')?.split(/\s+/).includes(itemtype)) {
      attachType(scope, Type);
    }
  }
}

function attachType(scope, Type) {
  if (Object.getPrototypeOf(scope) === Type.prototype) return;
  const before = Object.getOwnPropertyDescriptors(scope);
  Object.setPrototypeOf(scope, Type.prototype);
  new Type(scope);
  declaredArrays.set(scope, new Set(Object.entries(Object.getOwnPropertyDescriptors(scope))
    .filter(([name, descriptor]) => Array.isArray(descriptor.value) && before[name]?.value !== descriptor.value)
    .map(([name]) => name)));
  enhanceScope(scope);
}

function ensureType(scope) {
  for (const itemtype of scope.getAttribute('itemtype')?.split(/\s+/) ?? []) {
    if (!itemtype.startsWith('javascript:')) continue;
    const Type = registeredTypes.get(itemtype) ?? globalThis[itemtype.slice('javascript:'.length)];
    if (typeof Type === 'function' && HTMLMicrodataElement.prototype.isPrototypeOf(Type.prototype)) {
      attachType(scope, Type);
      return;
    }
  }
}

function attachDocumentTypes() {
  for (const scope of document.querySelectorAll('[itemscope]')) ensureType(scope);
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachDocumentTypes, { once: true });
  } else {
    queueMicrotask(attachDocumentTypes);
  }
}

function prepareScalarValue(element) {
  if (Object.hasOwn(element, 'value')) return;

  if (element.tagName === 'A') {
    Object.defineProperty(element, 'value', {
      configurable: true,
      get() { return this.href || this.getAttribute('href') || ''; },
      set(value) { this.setAttribute('href', String(value)); },
    });
    return;
  }

  if (element.tagName !== 'META') {
    if (!('value' in element)) {
      Object.defineProperty(element, 'value', {
        configurable: true,
        get() { return this.textContent; },
        set(value) { this.textContent = String(value); },
      });
    }
    return;
  }

  Object.defineProperty(element, 'value', {
    configurable: true,
    get() { return this.content; },
    set(value) { this.content = String(value); },
  });
}

function setScalarValue(element, value) {
  prepareScalarValue(element);
  element.value = String(value);
  // Native controls have a live value and a separate serialized default.
  if (element.tagName === 'INPUT' && element.type !== 'file') element.setAttribute('value', element.value);
  if (element.tagName === 'TEXTAREA') element.defaultValue = element.value;
  if (element.tagName === 'SELECT') {
    for (const option of element.options) option.defaultSelected = option.selected;
  }
}

// A template contributes one property to its owner. Anonymous scopes (such as
// a header holding an itemref target) keep their own descendants out of that set.
function templateItem(root, name) {
  const names = element => element.getAttribute('itemprop')?.split(/\s+/) ?? [];
  if (names(root).includes(name)) return root;
  if (root.matches('[itemscope], [itemprop]')) return null;
  const items = [...root.querySelectorAll('[itemprop]')].filter(element =>
    names(element).includes(name) && !element.parentElement.closest('[itemscope]'));
  return items.length === 1 ? items[0] : null;
}

function templateFor(scope, name, property) {
  const types = new Set(scope.getAttribute('itemtype')?.split(/\s+/) ?? []);
  if (property) types.add(property.declaredType);
  const templates = [...scope.ownerDocument.querySelectorAll('template[for]')];
  for (const type of types) {
    const binding = `${type}#${name}`;
    const matches = templates.filter(template => template.getAttribute('for').trim() === binding);
    if (!matches.length) continue;
    const content = matches[0].content;
    const root = content.firstElementChild;
    const item = root && templateItem(root, name);
    if (matches.length !== 1 || content.childElementCount !== 1 || !item) {
      throw new TypeError(`Expected one template with one ${name} property root for ${binding}`);
    }
    if (property?.type && item.hasAttribute('itemscope') &&
        !item.getAttribute('itemtype')?.split(/\s+/).includes(property.type)) {
      throw new TypeError(`Template for ${binding} must create a ${property.type} item`);
    }
    return { root, item };
  }
  return null;
}

// Recover the same unit after a reload or a remote replacement. Only a
// matching template wrapper at the insertion point belongs to this occurrence.
export function occurrenceRoot(item, name = item.getAttribute('itemprop')?.split(/\s+/)[0]) {
  const owner = item.parentElement?.closest('[itemscope]');
  if (!name || !owner) return item;
  const destination = propertySource(owner, name) ?? owner;
  if (item.parentElement === destination || !destination.contains(item)) return item;
  const template = templateFor(owner, name, schemaProperties(owner).get(name));
  if (!template || template.item === template.root) return item;
  let root = item;
  while (root.parentElement !== destination) root = root.parentElement;
  if (root.localName !== template.root.localName ||
      ![...template.root.classList].every(token => root.classList.contains(token))) return item;
  // Match only properties owned through this wrapper, even when it is attached.
  const members = propertyElements(owner, name).filter(member => root.contains(member));
  return members.length === 1 && members[0] === item ? root : item;
}

function isCollection(scope, name, property = schemaProperties(scope).get(name)) {
  if (property) return property.max === Infinity;
  ensureType(scope);
  return declaredArrays.get(scope)?.has(name) || Array.isArray(Object.getOwnPropertyDescriptor(scope, name)?.value)
    || Boolean(templateFor(scope, name));
}

function propertyNames(scope) {
  const names = new Set(propertyElements(scope).flatMap(element => element.getAttribute('itemprop').split(/\s+/)));
  for (const name of declaredArrays.get(scope) ?? []) names.add(name);
  for (const property of schemaProperties(scope).values()) {
    if (property.max === Infinity) names.add(property.name);
  }
  names.delete('');
  return [...names];
}

function elementValue(element) {
  if (element.hasAttribute('itemscope')) return liveScopeObject(element);
  prepareScalarValue(element);
  return element.value;
}

function liveArray(scope, name) {
  let arrays = arrayValues.get(scope);
  if (!arrays) {
    arrays = new Map();
    arrayValues.set(scope, arrays);
  }
  if (arrays.has(name)) return arrays.get(name);

  const target = [];
  const value = new Proxy(target, {
    get(array, property, receiver) {
      if (property === 'length') return propertyElements(scope, name).length;
      if (property === 'push') return (...values) => {
        const offset = propertyElements(scope, name).length;
        const definition = schemaProperties(scope).get(name);
        const writes = values.map((value, i) => prepareOccurrence(scope, name, value, definition, null, offset + i));
        for (const write of writes) write.apply();
        return offset + writes.length;
      };
      if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) {
        const element = propertyElements(scope, name)[Number(property)];
        return element && readTransformer(scope, name, elementValue(element));
      }
      return Reflect.get(array, property, receiver);
    },
    set(array, property, next, receiver) {
      if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) {
        const index = Number(property);
        const items = propertyElements(scope, name);
        if (index > items.length) throw new RangeError('Array items must be written in order');
        prepareOccurrence(scope, name, next, schemaProperties(scope).get(name), items[index], index).apply();
        return true;
      }
      return Reflect.set(array, property, next, receiver);
    },
    has(array, property) {
      if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) {
        return Number(property) < propertyElements(scope, name).length;
      }
      return Reflect.has(array, property);
    },
    ownKeys(array) {
      const length = propertyElements(scope, name).length;
      array.length = length;
      return [...Array.from({ length }, (_, index) => String(index)), 'length'];
    },
    getOwnPropertyDescriptor(array, property) {
      if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) {
        const element = propertyElements(scope, name)[Number(property)];
        if (element) return { configurable: true, enumerable: true, writable: true, value: elementValue(element) };
      }
      return Reflect.getOwnPropertyDescriptor(array, property);
    },
  });
  arrays.set(name, value);
  return value;
}

function liveScopeObject(scope) {
  if (scopeValues.has(scope)) return scopeValues.get(scope);
  const value = new Proxy({}, {
    get(target, property, receiver) {
      ensureType(scope);
      if (typeof property !== 'string') return Reflect.get(target, property, receiver);
      if (isCollection(scope, property)) return liveArray(scope, property);
      const elements = propertyElements(scope, property);
      if (!elements.length) return Reflect.get(target, property, receiver);
      return readTransformer(scope, property, elementValue(elements[0]));
    },
    set(target, property, next) {
      if (typeof property !== 'string') return Reflect.set(target, property, next);
      writeProperty(scope, property, next);
      return true;
    },
    ownKeys() { return propertyNames(scope); },
    has(target, property) {
      return (typeof property === 'string' && (propertyElements(scope, property).length > 0 || isCollection(scope, property)))
        || Reflect.has(target, property);
    },
    getOwnPropertyDescriptor(target, property) {
      if (typeof property === 'string' && (propertyElements(scope, property).length || isCollection(scope, property))) {
        return { configurable: true, enumerable: true, writable: true, value: value[property] };
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  });
  scopeValues.set(scope, value);
  return value;
}

function tagFor(Type) {
  if (typeof Type === 'string' && ['header', 'h2', 'h3'].includes(Type)) return Type;
  if (Type?.prototype && HTMLMicrodataElement.prototype.isPrototypeOf(Type.prototype)) {
    return Type.tagName || 'div';
  }

  // Build a map of every HTML*Element interface on globalThis to its tag name.
  // This replaces the hardcoded list of 7 tags with a complete mapping.
  if (!tagFor._tagMap?.has(Type)) {
    tagFor._tagMap = new Map();
    const elementInterfaces = [
      'HTMLAnchorElement', 'HTMLAreaElement', 'HTMLAudioElement', 'HTMLBaseElement',
      'HTMLBaseFontElement', 'HTMLBodyElement', 'HTMLBRElement', 'HTMLButtonElement',
      'HTMLCanvasElement', 'HTMLDataElement', 'HTMLDataListElement', 'HTMLDetailsElement',
      'HTMLDialogElement', 'HTMLDirectoryElement', 'HTMLDivElement', 'HTMLDListElement',
      'HTMLEmbedElement', 'HTMLFieldSetElement', 'HTMLFontElement', 'HTMLFormElement',
      'HTMLFrameElement', 'HTMLFrameSetElement', 'HTMLHeadingElement', 'HTMLHeadElement',
      'HTMLHRElement', 'HTMLHtmlElement', 'HTMLIFrameElement', 'HTMLImageElement',
      'HTMLInputElement', 'HTMLLabelElement', 'HTMLLegendElement', 'HTMLLIElement',
      'HTMLLinkElement', 'HTMLMapElement', 'HTMLMarqueeElement', 'HTMLMediaElement',
      'HTMLMenuElement', 'HTMLMetaElement', 'HTMLMeterElement', 'HTMLModElement',
      'HTMLObjectElement', 'HTMLOListElement', 'HTMLOptGroupElement', 'HTMLOptionElement',
      'HTMLOutputElement', 'HTMLParagraphElement', 'HTMLParamElement', 'HTMLPictureElement',
      'HTMLPreElement', 'HTMLProgressElement', 'HTMLQuoteElement', 'HTMLScriptElement',
      'HTMLSelectElement', 'HTMLSlotElement', 'HTMLSourceElement', 'HTMLSpanElement',
      'HTMLStyleElement', 'HTMLTableCaptionElement', 'HTMLTableCellElement',
      'HTMLTableColElement', 'HTMLTableElement', 'HTMLTableRowElement',
      'HTMLTableSectionElement', 'HTMLTemplateElement', 'HTMLTextAreaElement',
      'HTMLTimeElement', 'HTMLTitleElement', 'HTMLTrackElement', 'HTMLUListElement',
      'HTMLVideoElement',
      'HTMLAppletElement', 'HTMLBGSoundElement', 'HTMLIsIndexElement',
      'HTMLKeygenElement', 'HTMLListingElement', 'HTMLNextIdElement',
      'HTMLNoEmbedElement', 'HTMLNoScriptElement', 'HTMLPlainTextElement',
      'HTMLRBElement', 'HTMLRTElement', 'HTMLRTCElement', 'HTMLXmpElement',
    ];

    const specialCases = new Map([
      ['HTMLAnchorElement', 'a'],
      ['HTMLAreaElement', 'area'],
      ['HTMLBaseElement', 'base'],
      ['HTMLBRElement', 'br'],
      ['HTMLDListElement', 'dl'],
      ['HTMLEmbedElement', 'embed'],
      ['HTMLFieldSetElement', 'fieldset'],
      ['HTMLHRElement', 'hr'],
      ['HTMLIFrameElement', 'iframe'],
      ['HTMLImageElement', 'img'],
      ['HTMLLIElement', 'li'],
      ['HTMLOListElement', 'ol'],
      ['HTMLOptGroupElement', 'optgroup'],
      ['HTMLParagraphElement', 'p'],
      ['HTMLPreElement', 'pre'],
      ['HTMLQuoteElement', 'blockquote'],
      ['HTMLTableCaptionElement', 'caption'],
      ['HTMLTableCellElement', 'td'],
      ['HTMLTableColElement', 'col'],
      ['HTMLTableRowElement', 'tr'],
      ['HTMLTableSectionElement', 'tbody'],
      ['HTMLTextAreaElement', 'textarea'],
      ['HTMLUListElement', 'ul'],
      ['HTMLHeadingElement', 'h1'],
    ]);

    for (const name of elementInterfaces) {
      const InterfaceCtor = globalThis[name];
      if (!InterfaceCtor) continue;
      let tag = specialCases.get(name);
      if (!tag) {
        tag = name.replace(/^HTML/, '').replace(/Element$/, '').toLowerCase();
      }
      tagFor._tagMap.set(InterfaceCtor, tag);
    }
  }

  const match = tagFor._tagMap.get(Type);
  if (match) return match;

  throw new TypeError(`Unsupported template element: ${Type?.name}`);
}

function hasTemplateValue(template, data) {
  return Object.entries(template).some(([name, descriptor]) =>
    (name.startsWith('$') && Array.isArray(descriptor)) ||
    (!name.startsWith('$') && (
    Object.hasOwn(data, name) ||
    (Array.isArray(descriptor) && hasTemplateValue(descriptor[1], data)))),
  );
}

function renderTemplateChildren(parent, template, data) {
  for (const [name, descriptor] of Object.entries(template)) {
    if (name.startsWith('@') && !Array.isArray(descriptor)) {
      if (name === '@text') parent.textContent = String(descriptor);
      else parent.setAttribute(name.slice(1), String(descriptor));
      continue;
    }
    const [Type, children] = Array.isArray(descriptor) ? descriptor : [descriptor, null];
    if (!name.startsWith('$') && !Object.hasOwn(data, name) && !(children && hasTemplateValue(children, data))) continue;
    const child = parent.ownerDocument.createElement(tagFor(Type));
    if (!name.startsWith('$')) child.setAttribute('itemprop', name);
    const nestedScope = Type?.prototype && HTMLMicrodataElement.prototype.isPrototypeOf(Type.prototype);
    if (nestedScope) {
      child.setAttribute('itemscope', '');
      child.setAttribute('itemtype', [`javascript:${Type.name}`, ...Type.itemtype ?? []].join(' '));
    }
    parent.append(child);
    if (Object.hasOwn(data, name) && !nestedScope) {
      setScalarValue(child, data[name]);
    }
    if (children) {
      const childData = nestedScope && Object.hasOwn(data, name) && Object.hasOwn(children, 'source')
        ? { ...data, source: data[name] } : data;
      renderTemplateChildren(child, children, childData);
    }
  }
}

function rebaseTemplateIds(root) {
  const elements = [root, ...root.querySelectorAll('*')];
  const ids = new Map();
  const suffix = createUUID();
  for (const element of elements) {
    if (!element.id) continue;
    const old = element.id;
    if (ids.has(old)) throw new TypeError(`Duplicate template ID: ${old}`);
    element.id = `${old}-${suffix}`;
    ids.set(old, element.id);
  }
  if (!ids.size) return;
  for (const element of elements) {
    for (const attr of ['itemref', 'commandfor', 'for', 'aria-labelledby', 'aria-describedby', 'aria-controls']) {
      const value = element.getAttribute(attr);
      if (value) element.setAttribute(attr, value.replace(/\S+/g, id => ids.get(id) ?? id));
    }
    for (const attr of ['data-scope', 'href']) {
      const fragment = element.getAttribute(attr);
      if (fragment?.startsWith('#') && ids.has(fragment.slice(1))) {
        element.setAttribute(attr, '#' + ids.get(fragment.slice(1)));
      }
    }
  }
}

function resolveSelfTargets(root, name, fresh) {
  const selfTarget = '[commandfor="@self"], [data-scope="@self"], [data-microdata-target="@self"]';
  for (const item of [root, ...root.querySelectorAll('[itemscope]')]) {
    if (!item.hasAttribute('itemscope')) continue;
    const targets = [...item.querySelectorAll(selfTarget)]
      .filter(control => control.closest('[itemscope]') === item);
    if (item.matches(selfTarget)) targets.push(item);
    if (!item.id && (targets.length || (fresh && item.matches('[itemprop], [itemtype]')))) {
      const prefix = item.getAttribute('itemprop')?.split(/\s+/)[0] || name;
      item.id = `${prefix}-${createUUID()}`;
    }
    for (const target of targets) {
      if (target.getAttribute('commandfor') === '@self') target.setAttribute('commandfor', item.id);
      if (target.getAttribute('data-scope') === '@self') target.setAttribute('data-scope', `#${item.id}`);
      if (target.getAttribute('data-microdata-target') === '@self') target.setAttribute('data-microdata-target', `#${item.id}`);
    }
  }
}

function cloneTemplate(doc, prototype, name) {
  const root = doc.importNode(prototype, true);
  rebaseTemplateIds(root);
  resolveSelfTargets(root, name, true);
  return root;
}

// A native appendChild moves one element. Presentations with sibling headings
// or controls belong to their owner/property binding and cannot travel with it.
function standaloneTemplate(doc, type) {
  let match;
  for (const template of doc.querySelectorAll('template[for]')) {
    const root = template.content.firstElementChild;
    if (!root?.hasAttribute('itemscope') || schemaForItem(root, doc)?.type !== type) continue;
    const binding = template.getAttribute('for').trim();
    const split = binding.lastIndexOf('#');
    const name = binding.slice(split + 1);
    if (split < 1 || !root.getAttribute('itemprop')?.split(/\s+/).includes(name)) continue;
    const owner = schemaByType(binding.slice(0, split), doc);
    if (propertiesOfSchema(owner).get(name)?.type !== type) continue;
    if (template.content.childElementCount !== 1) throw new TypeError(`Expected one template root for ${binding}`);
    const refs = [root, ...root.querySelectorAll('[itemref]')];
    const ids = new Set([root.id, ...Array.from(root.querySelectorAll('[id]'), element => element.id)]);
    if (refs.some(element => element.getAttribute('itemref')?.split(/\s+/).some(id => id && !ids.has(id)))) continue;
    if (match) throw new TypeError(`Multiple templates create ${type}. Use the owner's property to select a template.`);
    match = root;
  }
  return match;
}

export function createSchemaItem(doc, type, fields, validateScalar) {
  if (!schemaByType(type, doc)) throw new TypeError(`Unknown schema: ${type}`);
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new TypeError('Schema fields must be an object');
  }
  const template = standaloneTemplate(doc, type);
  let item;
  if (template) {
    item = cloneTemplate(doc, template, 'item');
  } else {
    item = doc.createElement('div');
    item.setAttribute('itemscope', '');
    item.setAttribute('itemtype', type);
    resolveSelfTargets(item, 'item', true);
  }
  writeMicrodataFields(item, fields);
  validateItem(item, new Set(), validateScalar);
  enhanceScope(item);
  return item;
}

function newProperty(scope, name, value, property) {
  const doc = scope.ownerDocument;
  const prototype = templateFor(scope, name, property);
  const object = value !== null && typeof value === 'object';
  ensureType(scope);
  const legacy = scope.constructor[name];
  let item;
  let root;
  if (prototype) {
    root = cloneTemplate(doc, prototype.root, name);
    stagePropertyTemplate(root, scope);
    item = templateItem(root, name);
  } else if (legacy && object && (Array.isArray(legacy) || typeof legacy === 'object')) {
    const [Type, children] = Array.isArray(legacy) ? legacy : [globalThis.HTMLDivElement, legacy];
    item = doc.createElement(tagFor(Type));
    item.setAttribute('itemprop', name);
    item.setAttribute('itemscope', '');
    if (Type?.prototype && HTMLMicrodataElement.prototype.isPrototypeOf(Type.prototype)) {
      item.setAttribute('itemtype', [`javascript:${Type.name}`, ...Type.itemtype ?? []].join(' '));
    }
    const checked = Object.fromEntries(Object.entries(value).map(([key, field]) =>
      [key, validateMicrodataWrite(item, key, field)]));
    renderTemplateChildren(item, children, checked);
    resolveSelfTargets(item, name, false);
    validateItem(item);
    return { item };
  } else {
    item = doc.createElement(object ? 'div' : 'meta');
    item.setAttribute('itemprop', name);
    if (object) {
      item.setAttribute('itemscope', '');
      if (property?.type) item.setAttribute('itemtype', property.type);
    }
  }
  if (item.hasAttribute('itemscope') !== object) {
    throw new TypeError(`Expected ${name} to contain ${item.hasAttribute('itemscope') ? 'an item' : 'a scalar value'}`);
  }
  const populate = object ? prepareFields(item, value) : () => setScalarValue(item, value);
  return { item, root, populate };
}

// Prepare every field before publishing a DOM change. Existing singular items and
// their IDs, focus, and persistence metadata survive an edit.
function prepareOccurrence(scope, name, input, property, existing, index) {
  const repeated = index !== undefined;
  if (Array.isArray(input)) throw new TypeError(`Expected one value for ${name}`);
  if (repeated && !property && !templateFor(scope, name) && (input === null || typeof input !== 'object')) {
    throw new TypeError('Array items must be objects');
  }
  const value = validateMicrodataWrite(scope, name, input, { property, collection: repeated, index });
  if (existing && !repeated) {
    if (existing.hasAttribute('itemscope') && value !== null && typeof value === 'object') {
      if (property?.type && !existing.getAttribute('itemtype')?.split(/\s+/).includes(property.type)) {
        throw new TypeError(`Expected ${name} to contain a ${property.type} item`);
      }
      return { item: existing, apply: prepareFields(existing, value) };
    }
    if (!existing.hasAttribute('itemscope') && (value === null || typeof value !== 'object')) {
      return { item: existing, apply() { setScalarValue(existing, value); } };
    }
  }
  const { item, root = item, populate } = newProperty(scope, name, value, property);
  return { item, apply() {
    populate?.();
    if (existing) replacePropertyElement(existing, name, item, root);
    else (propertySource(scope, name) ?? scope).append(root);
    if (item.hasAttribute('itemscope')) enhanceScope(item);
  } };
}

function replacePropertyElement(element, name, replacement, replacementRoot = replacement) {
  const root = occurrenceRoot(element, name);
  const replaced = replacement?.getAttribute('itemprop').split(/\s+/) ?? [name];
  const remaining = element.getAttribute('itemprop').split(/\s+/).filter(token => token && !replaced.includes(token));
  if (remaining.length) {
    element.setAttribute('itemprop', remaining.join(' '));
    if (replacementRoot) root.before(replacementRoot);
  } else if (replacementRoot) {
    root.replaceWith(replacementRoot);
  } else {
    root.remove();
  }
}

function prepareProperty(scope, name, value, property, items) {
  if (!isCollection(scope, name, property)) {
    checkCount(property, Math.max(1, items.length));
    return prepareOccurrence(scope, name, value, property, items[0]).apply;
  }
  if (!Array.isArray(value)) throw new TypeError(`Expected an array for ${name}`);
  checkCount(property, value.length);
  const writes = value.map((input, index) => prepareOccurrence(scope, name, input, property, items[index], index));
  return () => {
    for (const write of writes) write.apply();
    for (const extra of items.slice(writes.length)) replacePropertyElement(extra, name);
  };
}

function prepareFields(scope, data) {
  const properties = schemaProperties(scope);
  const writes = Object.entries(data).map(([name, value]) =>
    prepareProperty(scope, name, value, properties.get(name), propertyElements(scope, name)));
  for (const [name, property] of properties) {
    if (!Object.hasOwn(data, name)) checkPropertyElements(property, propertyElements(scope, name));
  }
  for (const element of propertyElements(scope)) {
    if (!element.hasAttribute('itemscope')) continue;
    const names = element.getAttribute('itemprop').split(/\s+/);
    if (names.every(name => !Object.hasOwn(data, name))) validateItem(element);
  }
  return () => { for (const write of writes) write(); };
}

export function writeMicrodataFields(scope, data) {
  prepareFields(scope, data)();
}

export function boundPropertyTarget(scope, name, mode) {
  const property = schemaProperties(scope).get(name);
  const repeated = isCollection(scope, name, property);
  if (!property && !repeated) throw new TypeError(`Unknown bound property: ${name}`);
  const items = propertyElements(scope, name);
  const append = mode === 'append' || (mode === 'legacy' && repeated);
  if (append) checkCount(property, items.length + 1);
  else if (mode === 'edit' && (repeated || items.length !== 1)) {
    throw new TypeError(`To edit ${name}, select one existing item or singular value.`);
  }
  return { property, items, append };
}

export function writeBoundProperty(scope, name, fields, mode = 'legacy') {
  const { property, items, append } = boundPropertyTarget(scope, name, mode);
  const sample = templateFor(scope, name, property)?.item ?? items[0];
  const itemValued = sample ? sample.hasAttribute('itemscope') :
    !property || Boolean(schemaByType(property.type, scope.ownerDocument)) || Array.isArray(scope.constructor[name]);
  if (!itemValued && (Object.keys(fields).length !== 1 || !Object.hasOwn(fields, name))) {
    throw new TypeError(`A scalar property form needs one field named ${name}`);
  }
  const existing = append ? null : items[0];
  const write = prepareOccurrence(scope, name, itemValued ? fields : fields[name], property,
    existing, append ? items.length : undefined);
  write.apply();
  return { item: write.item, created: !existing };
}

function prepareScopeValue(element) {
  if (Object.hasOwn(element, 'value')) return;
  Object.defineProperty(element, 'value', {
    configurable: true,
    get() {
      ensureType(this);
      const name = this.getAttribute('itemprop')?.split(/\s+/)[0];
      const parent = this.parentElement?.closest('[itemscope]');
      if (parent) ensureType(parent);
      if (name && !(parent && (schemaProperties(parent).has(name) || isCollection(parent, name))) && !schemaForItem(this)) {
        if (!scopeValueWrappers.has(this)) {
          const scope = this;
          scopeValueWrappers.set(this, new Proxy({}, {
            get(_, property) { return property === name ? liveScopeObject(scope) : undefined; },
            ownKeys() { return [name]; },
            getOwnPropertyDescriptor(_, property) {
              if (property === name) return { configurable: true, enumerable: true, value: liveScopeObject(scope) };
            },
          }));
        }
        return scopeValueWrappers.get(this);
      }
      return liveScopeObject(this);
    },
  });
}

function readProperty(scope, name) {
  const element = propertyElements(scope, name)[0];
  if (!element) return undefined;
  if (element.hasAttribute('itemscope')) return readTransformer(scope, name, enhanceScope(element));
  prepareScalarValue(element);
  return readTransformer(scope, name, element.value);
}

function writeProperty(scope, name, value) {
  prepareProperty(scope, name, value, schemaProperties(scope).get(name), propertyElements(scope, name))();
}

export function enhanceScope(scope) {
  if (proxies.has(scope)) return proxies.get(scope);
  prepareScopeValue(scope);

  const properties = propertyElements(scope);
  for (const element of properties) {
    if (element.hasAttribute('itemscope')) prepareScopeValue(element);
    else prepareScalarValue(element);
  }
  const names = new Set(properties.flatMap((element) =>
    element.getAttribute('itemprop').split(/\s+/).filter(Boolean),
  ));
  for (const name of names) {
    if (Object.hasOwn(scope, name)) continue;
    Object.defineProperty(scope, name, {
      configurable: true,
      get() { return readProperty(this, name); },
      set(value) { writeProperty(this, name, value); },
    });
  }

  const proxy = new Proxy(scope, {
    get(target, name, receiver) {
      if (typeof name === 'string' && propertyElements(target, name).length) {
        return readProperty(target, name);
      }
      return Reflect.get(target, name, receiver);
    },
    set(target, name, value, receiver) {
      if (typeof name === 'string' && (propertyElements(target, name).length || !(name in target))) {
        writeProperty(target, name, value);
        return true;
      }
      return Reflect.set(target, name, value, receiver);
    },
  });
  proxies.set(scope, proxy);
  return proxy;
}

Object.defineProperty(HTMLElement.prototype, 'value', {
  configurable: true,
  get() {
    if (this.hasAttribute('itemscope')) {
      enhanceScope(this);
      return this.value;
    }
    if (!this.hasAttribute('itemprop')) return undefined;
    if (this.tagName === 'A') return this.href || this.getAttribute('href') || '';
    if (this.tagName === 'META') return this.content;
    return this.textContent;
  },
  set(value) {
    if (!this.hasAttribute('itemprop') || this.hasAttribute('itemscope')) {
      Object.defineProperty(this, 'value', { configurable: true, writable: true, value });
    } else if (this.tagName === 'A') {
      this.setAttribute('href', String(value));
    } else if (this.tagName === 'META') {
      this.content = String(value);
    } else {
      this.textContent = String(value);
    }
  },
});

if (typeof document !== 'undefined') {
  for (const scope of document.querySelectorAll('[itemscope]')) enhanceScope(scope);
}
