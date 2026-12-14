import { createSchemaItem, HTMLMicrodataElement, setMicrodataReadTransformer, setMicrodataWriteValidator } from './microdom.mjs';
import { schemaItemMatcher, searchSchemaItems } from './schema-search.mjs';

import {
  checkCount, propertyElements, scalar, schemaByType, schemaDeclarations, schemaProperties, SchemaValidationError,
} from './schema-properties.mjs';
export { SchemaValidationError };

const TYPE_PREFIX = 'https://schema.host/';
const primitiveTypes = new Set([
  'Text', 'String', 'URL', 'Number', 'FloatingPoint', 'Integer', 'Boolean', 'Date', 'DateTime', 'Cardinal',
]);
const compiledBindings = new Map();

export class HTMLMicrodataItem extends HTMLMicrodataElement {
  static tagName = 'div';
}

export class HTMLMicrodataModule extends HTMLMicrodataItem {
  static itemtype = ['https://pagelove.org/JavaScript/Module'];
}

globalThis.HTMLMicrodataItem = HTMLMicrodataItem;
globalThis.HTMLMicrodataModule = HTMLMicrodataModule;

function enumValues(type, document) {
  if (!type) return null;
  const enumeration = [...document.querySelectorAll('[itemscope][itemtype~="https://schema.host/Enum"]')]
    .find(item => scalar(item, 'name') === type || scalar(item, 'type') === type);
  if (!enumeration) return null;
  return propertyElements(enumeration, 'value').map((element) =>
    element.tagName === 'META' ? element.getAttribute('content') : element.textContent,
  );
}

function bindingSource(definition, slot) {
  const binding = propertyElements(definition, slot)[0];
  if (!binding) return null;
  if (binding.tagName === 'SCRIPT') return binding.textContent;
  if (!binding.hasAttribute('itemscope')) return null;
  const source = propertyElements(binding, 'source')[0];
  return source?.textContent ?? null;
}

function compileBinding(source, type, name, slot) {
  if (compiledBindings.has(source)) return compiledBindings.get(source);
  try {
    const expression = source.trim().replace(/^export\s+default\s+/, '').replace(/;\s*$/, '');
    if (expression === source.trim()) throw new SyntaxError('Expected an export default function');
    const binding = new Function(`"use strict"; return (${expression});`)();
    if (typeof binding !== 'function') throw new TypeError('Default export must be a function');
    compiledBindings.set(source, binding);
    return binding;
  } catch (cause) {
    throw new SchemaValidationError(type, name, slot, `${slot} could not be compiled`, cause);
  }
}

function runBinding(source, type, name, slot, value) {
  const binding = compileBinding(source, type, name, slot);
  let result;
  try { result = binding(value); }
  catch (cause) { throw new SchemaValidationError(type, name, slot, `${slot} failed`, cause); }
  if (result && typeof result.then === 'function') {
    result.catch?.(() => {});
    throw new SchemaValidationError(type, name, slot, `${slot} must be synchronous`);
  }
  return result;
}

function checkPrimitive(type, value) {
  if (!type?.startsWith(TYPE_PREFIX)) return true;
  const kind = type.slice(TYPE_PREFIX.length);
  if (kind === 'Text' || kind === 'String') return true;
  if (kind === 'URL') {
    try { return Boolean(new URL(value).protocol); } catch { return false; }
  }
  if (kind === 'Number' || kind === 'FloatingPoint') {
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)
      && Number.isFinite(Number(value));
  }
  if (kind === 'Integer') {
    if (!/^[+-]?\d+$/.test(value)) return false;
    const integer = BigInt(value);
    return integer >= -(2n ** 63n) && integer < 2n ** 63n;
  }
  if (kind === 'Boolean') return value === 'true' || value === 'false';
  if (kind === 'Cardinal') return /^(0|1)\.\.(1|n)$/.test(value);
  if (kind === 'Date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  }
  if (kind === 'DateTime') {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
      && !Number.isNaN(Date.parse(value));
  }
  return true;
}

function validateWrite(scope, name, input, { index, collection, property = schemaProperties(scope).get(name) }) {
  if (!property) return input;
  const currentCount = propertyElements(scope, name).length;
  const count = collection ? Math.max(currentCount, index + 1) : Math.max(1, currentCount);
  checkCount(property, count);
  return validatePropertyValue(property, input);
}

// Forms can check a value before an item exists. Structural checks still run at the write.
export function validatePropertyValue(property, input) {
  const { definition, name, ownerType: type, type: valueType } = property;
  const doc = definition.ownerDocument;
  if (input !== null && typeof input === 'object') {
    if (valueType?.startsWith(TYPE_PREFIX) && primitiveTypes.has(valueType.slice(TYPE_PREFIX.length))) {
      throw new SchemaValidationError(type, name, 'type', `value is not a valid ${valueType}`);
    }
    return input;
  }
  if (schemaByType(valueType, doc)) {
    throw new SchemaValidationError(type, name, 'type', `expected an item of type ${valueType}`);
  }
  let value = String(input);
  const writer = bindingSource(definition, '@write');
  if (writer !== null) {
    value = String(runBinding(writer, type, name, '@write', value));
  }
  return validateStoredValue(property, value);
}

function validateStoredValue(property, value) {
  const { definition, name, ownerType: type, type: valueType } = property;
  if (!checkPrimitive(valueType, value)) {
    throw new SchemaValidationError(type, name, 'type', `value is not a valid ${valueType}`);
  }
  const allowed = enumValues(valueType, definition.ownerDocument);
  if (allowed && !allowed.includes(value)) {
    throw new SchemaValidationError(type, name, 'enum', `value must be one of: ${allowed.join(', ')}`);
  }
  const validator = bindingSource(definition, '@validate');
  if (validator !== null) {
    const accepted = runBinding(validator, type, name, '@validate', value);
    if (!accepted) throw new SchemaValidationError(type, name, '@validate',
      scalar(definition, 'description') || '@validate rejected the value');
  }
  return value;
}

function transformRead(scope, name, value) {
  const property = schemaProperties(scope).get(name);
  if (!property) return value;
  const source = bindingSource(property.definition, '@read');
  if (source === null) return value;
  return runBinding(source, property.ownerType, name, '@read', value);
}

setMicrodataWriteValidator(validateWrite);
setMicrodataReadTransformer(transformRead);

function schemaConstructor(doc, type) {
  return class SchemaItem {
    constructor(fields = {}) {
      return createSchemaItem(doc, type, fields, (property, element) =>
        validateStoredValue(property, String(element.value)));
    }

    static search(criteria, options) {
      return searchSchemaItems(doc, type, criteria, options);
    }

    static [Symbol.hasInstance](element) {
      return schemaItemMatcher(doc, type, true)(element);
    }
  };
}

function schemaRegistry(doc) {
  const constructors = new Map();
  function lookup(type) {
    if (typeof type !== 'string' || !schemaByType(type, doc)) return undefined;
    if (!constructors.has(type)) constructors.set(type, schemaConstructor(doc, type));
    return constructors.get(type);
  }
  return new Proxy(Object.create(null), {
    get: (_, type) => lookup(type),
    has: (_, type) => lookup(type) !== undefined,
    ownKeys: () => [...new Set(Array.from(schemaDeclarations(doc), ([type]) => type))],
    getOwnPropertyDescriptor(_, type) {
      const value = lookup(type);
      if (value) return { value, enumerable: true, configurable: true };
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
    preventExtensions: () => false,
  });
}

const registries = new WeakMap();
const DocumentType = globalThis.document?.defaultView?.Document;
if (DocumentType) {
  Object.defineProperty(DocumentType.prototype, 'schemas', {
    configurable: true,
    get() {
      if (!registries.has(this)) registries.set(this, schemaRegistry(this));
      return registries.get(this);
    },
  });
}
