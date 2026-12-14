import { propertyElements, schemaByType, schemaLineage } from './schema-properties.mjs';
import { enhanceScope } from './microdom.mjs';
import { selectorFor } from './element-selector.mjs';

// Pagelove's :value-equals compares attribute values literally. For a text
// property it compares the NFC text with whitespace runs collapsed.
const valueAttributes = new Map(Object.entries({
  meta: 'content', audio: 'src', embed: 'src', iframe: 'src', img: 'src', source: 'src', track: 'src',
  video: 'src', a: 'href', area: 'href', link: 'href', object: 'data', data: 'value', meter: 'value', time: 'datetime',
}));

function comparableValue(element) {
  const attribute = valueAttributes.get(element.localName);
  if (attribute && (element.localName !== 'time' || element.hasAttribute(attribute))) {
    return element.getAttribute(attribute) ?? '';
  }
  return element.textContent.normalize('NFC').replace(/\p{White_Space}+/gu, ' ').replace(/^ | $/g, '');
}

function dateText(value) {
  const millis = Date.prototype.getTime.call(value);
  if (!Number.isFinite(millis)) throw new RangeError('Invalid Date');
  if (Math.abs(Date.prototype.getUTCFullYear.call(value)) > 9999) throw new RangeError('Date outside years -9999 to 9999');
  return Date.prototype.toISOString.call(value).replace(/\.000Z$/, 'Z').replace(/(\.\d*?[1-9])0+Z$/, '$1Z');
}

function criterionText(key, value, temporal) {
  if (value == null) return null;
  if (['string', 'boolean', 'number'].includes(typeof value)) return String(value);
  const tag = Object.prototype.toString.call(value);
  if (tag === '[object Date]') return dateText(value);
  const kind = /^\[object Temporal\.(Instant|PlainDate|PlainDateTime|PlainTime|PlainYearMonth|PlainMonthDay|ZonedDateTime|Duration)\]$/.exec(tag)?.[1];
  if (kind && temporal?.[kind]) {
    const prototype = temporal[kind].prototype;
    // Calling the native method also checks the Temporal brand across realms.
    const text = prototype.toString.call(value, { calendarName: 'never' });
    if (kind === 'PlainMonthDay') return '--' + text.slice(-5);
    if (kind === 'Duration') {
      const { years, months, weeks, days } = value;
      const time = value.with({ years: 0, months: 0, weeks: 0, days: 0 });
      return time.round({ largestUnit: 'hours', smallestUnit: 'nanoseconds' }).with({ years, months, weeks, days }).toString();
    }
    return text;
  }
  throw new TypeError("search() criteria value for '" + key +
    "' must be a string, a number, a boolean, a Temporal value, a Date, null or undefined");
}

function criteriaGroups(criteria, temporal) {
  if (criteria == null || (Array.isArray(criteria) && criteria.length === 0)) return [[]];
  const groups = Array.isArray(criteria) ? criteria : [criteria];
  return Array.from(groups, (group, index) => {
    if (!group || (typeof group !== 'object' && typeof group !== 'function')) {
      throw new TypeError(Array.isArray(criteria) ? 'search() criteria list element at index ' + index + ' must be an object'
        : 'search() criteria must be null, an object, or an array of objects');
    }
    return Object.entries(group).map(([key, value]) => [key, criterionText(key, value, temporal)]);
  }).filter(group => group.every(([, value]) => value !== null));
}

function optionType(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'number') return Number.isInteger(value) && value === (value | 0) ? 'integer' : 'float';
  if (typeof value === 'string') return 'string';
  return Array.isArray(value) ? 'list' : 'map';
}

function searchOptions(options) {
  const parsed = { isa: false };
  if (options == null) return parsed;
  if (typeof options !== 'object' || Array.isArray(options)) {
    const kind = typeof options === 'function' ? 'function' : optionType(options);
    throw new TypeError('search() options must be a Map, got ' + kind);
  }
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined) continue;
    if (typeof value === 'string' && !value.isWellFormed()) {
      throw new TypeError("search() option '" + key + "' must be text that can be read, but it is not valid text");
    }
    if (key === 'isa') {
      if (typeof value !== 'boolean') throw new TypeError("search() option 'isa' must be a Bool, got " + optionType(value));
    } else if (key === 'from') {
      if (typeof value !== 'string') throw new TypeError("search() option 'from' must be a String, got " + optionType(value));
    } else throw new TypeError("search() unknown option '" + key + "'");
    parsed[key] = value;
  }
  return parsed;
}

function documentPath(doc) {
  const path = new URL(doc.URL).pathname;
  return path.startsWith('/') ? path : undefined;
}

// Resource globs have segment wildcards, recursive ** segments, character
// classes and brace alternatives. Emit regexp syntax only for glob operators.
function pathMatches(pattern, path) {
  if (pattern === undefined || pattern === path) return true;
  if (path === undefined || !/[*?]/.test(pattern)) return false;
  if (pattern.endsWith('/*') && (path === pattern.slice(0, -2) || path.startsWith(pattern.slice(0, -1)))) return true;

  const chars = Array.from(pattern);
  const literal = char => '\\u{' + char.codePointAt(0).toString(16) + '}';
  let source = '';
  let alternatives = 0;
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (char === '\\') {
      if (++i === chars.length) return false;
      source += literal(chars[i]);
    } else if (char === '*') {
      const start = i;
      while (chars[i + 1] === '*') i++;
      const recursive = i === start + 1 && (!start || chars[start - 1] === '/') && (!chars[i + 1] || chars[i + 1] === '/');
      if (recursive && chars[i + 1] === '/') {
        source += '(?:[^/]*/)*';
        i++;
      } else source += recursive ? '.*' : '[^/]*';
    } else if (char === '?') source += '[^/]';
    else if (char === '[') {
      let set = '';
      if (chars[i + 1] === '!' || chars[i + 1] === '^') { set = '^'; i++; }
      if (chars[i + 1] === ']') { set += literal(']'); i++; }
      while (++i < chars.length && chars[i] !== ']') set += chars[i] === '-' ? '-' : literal(chars[i]);
      if (i === chars.length) return false;
      source += '[' + set + ']';
    } else if (char === '{') {
      source += '(?:';
      alternatives++;
    } else if (char === '}') {
      if (!alternatives) return false;
      source += ')';
      alternatives--;
    } else if (char === ',' && alternatives) source += '|';
    else source += literal(char);
  }
  if (alternatives) return false;
  try { return new RegExp('^(?:' + source + ')$', 'su').test(path); }
  catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

function matchesProperties(item, groups) {
  const values = new Map();
  for (const element of propertyElements(item)) {
    if (element.hasAttribute('itemscope')) continue;
    const text = comparableValue(element);
    for (const name of element.getAttribute('itemprop').split(/\s+/)) {
      if (!values.has(name)) values.set(name, new Set());
      values.get(name).add(text);
    }
  }
  return groups.some(group => group.every(([name, expected]) => values.get(name)?.has(expected)));
}

const resultProperties = {
  $element: { configurable: true, get() { return this; } },
  $source: { configurable: true, get() { return documentPath(this.ownerDocument); } },
  $selector: { configurable: true, get() { return this.isConnected ? selectorFor(this) : undefined; } },
};

// Search and instanceof use the same type relationship. Share the answers
// for repeated type tokens within one scan, so schema edits affect the next.
export function schemaItemMatcher(doc, type, includeSubtypes) {
  const schema = schemaByType(type, doc);
  const subtypes = new Map();
  function matchesToken(token) {
    if (token === type) return true;
    if (!includeSubtypes) return false;
    if (!subtypes.has(token)) {
      const lineage = schemaLineage(schemaByType(token, doc), { rejectCycles: false });
      let matches = false;
      for (const ancestor of lineage) {
        if (ancestor === schema) { matches = true; break; }
      }
      subtypes.set(token, matches);
    }
    return subtypes.get(token);
  }
  return element => Boolean(schema && element?.nodeType === 1 && element.ownerDocument === doc &&
    element.namespaceURI === 'http://www.w3.org/1999/xhtml' && element.hasAttribute?.('itemscope') &&
    element.getAttribute('itemtype')?.split(/\s+/).some(matchesToken));
}

export function searchSchemaItems(doc, type, criteria, options) {
  const groups = criteriaGroups(criteria, doc.defaultView?.Temporal ?? globalThis.Temporal);
  const { isa, from } = searchOptions(options);
  if (!groups.length || !pathMatches(from, documentPath(doc))) return [];
  const matchesType = schemaItemMatcher(doc, type, isa);
  const results = [];
  const all = groups.some(group => group.length === 0);
  for (const item of doc.querySelectorAll('[itemscope][itemtype]')) {
    if (!matchesType(item)) continue;
    if (!all && !matchesProperties(item, groups)) continue;
    enhanceScope(item);
    if (Object.getOwnPropertyDescriptor(item, '$element')?.get !== resultProperties.$element.get) {
      Object.defineProperties(item, resultProperties);
    }
    results.push(item);
  }
  return results;
}
