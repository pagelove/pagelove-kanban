// Bind ordinary HTML forms to typed microdata items and collections.
// Schema actions edit the selected item by default. A POST appends to the named property.
import { boundFormIn, currentItem, formBinding, formDeclaration, invokerScope, parseBinding, scopeFor } from './form-binding.mjs';
import { checkFields, setFieldError } from './form-validation.mjs';
import { boundPropertyTarget, occurrenceRoot, writeBoundProperty, writeMicrodataFields } from './microdom.mjs';
import { withoutSaving } from './persistence-hold.mjs';
import { validateTransfer } from './schema-properties.mjs';
import { randomUUID as createUUID } from './uuid.mjs';

function fieldsFor(form, FormData) {
  const data = Object.create(null);
  for (const [name, value] of new FormData(form)) {
    if (Object.hasOwn(data, name)) throw new TypeError(`Duplicate form field: ${name}`);
    if (typeof value !== 'string') throw new TypeError(`File fields are not supported: ${name}`);
    data[name] = value;
  }
  return data;
}

const legacyRemoveButton = 'button[data-microdata-remove]:not([command])';

function upgradeRemoveButtons(root) {
  const buttons = root.matches?.(legacyRemoveButton) ? [root] : root.querySelectorAll(legacyRemoveButton);
  for (const button of buttons) {
    const target = button.getAttribute('data-scope') ?? button.getAttribute('data-microdata-target');
    if (target !== null && !/^#[\w-]+$/.test(target)) continue;
    withoutSaving(button, () => {
      button.setAttribute('command', '--remove');
      if (target !== null) button.setAttribute('commandfor', target.slice(1));
      button.removeAttribute('data-scope');
      button.removeAttribute('data-microdata-target');
      button.removeAttribute('data-microdata-remove');
    });
  }
}

export function startForms({
  document = globalThis.document,
  FormData = globalThis.FormData,
  MutationObserver = globalThis.MutationObserver,
  randomUUID = createUUID,
} = {}) {
  if (!document || !FormData) throw new TypeError('A document and FormData are required');

  const preparedDialogs = new Set();
  const managedValidation = new Map();
  const invokerTargets = new WeakMap();
  const boundRemoveButtons = new WeakSet();
  const removeListeners = new (document.defaultView?.AbortController ?? globalThis.AbortController)();
  let displayObserver;
  let displayQueued = false;

  function prepareValidation(form) {
    if (managedValidation.has(form)) return;
    managedValidation.set(form, form.noValidate);
    // requestSubmit() otherwise checks stale custom errors before firing submit
    // when a script changes a value without an input event.
    if (!form.noValidate) withoutSaving(form, () => { form.noValidate = true; });
  }

  function releaseValidation(form) {
    if (!managedValidation.has(form)) return;
    for (const control of form.elements) setFieldError(control);
    if (!managedValidation.get(form)) withoutSaving(form, () => { form.noValidate = false; });
    managedValidation.delete(form);
  }

  function refreshDisplay(dialog) {
    const form = boundFormIn(dialog);
    const selected = currentItem(invokerTargets.get(form), document);
    if (!selected && dialog.open) {
      dialog.close();
      return;
    }
    for (const display of dialog.querySelectorAll?.('[data-microdata-text]') ?? []) {
      const { type, property } = parseBinding(display.getAttribute('data-microdata-text'));
      if (!property) throw new TypeError('A display binding needs type#property');
      let scope = selected;
      while (scope && !scope.getAttribute?.('itemtype')?.split(/\s+/).includes(type)) scope = scope.parentElement;
      const value = scope?.value?.[property];
      const text = value == null ? '' : String(value);
      if (display.textContent !== text) display.textContent = text;
    }
  }

  function refreshDisplays() {
    displayQueued = false;
    for (const dialog of preparedDialogs) {
      if (!dialog.open) continue;
      refreshDisplay(dialog);
    }
  }

  function watchDisplays(dialog) {
    if (!dialog.querySelectorAll?.('[data-microdata-text]')?.length) return;
    preparedDialogs.add(dialog);
    if (!displayObserver && MutationObserver && document.documentElement) {
      displayObserver = new MutationObserver(() => {
        if (displayQueued) return;
        displayQueued = true;
        queueMicrotask(refreshDisplays);
      });
      displayObserver.observe(document.documentElement, {
        subtree: true, childList: true, attributes: true, characterData: true,
      });
    }
    refreshDisplay(dialog);
  }

  function bindDialogRemoveButtons(dialog, item) {
    for (const button of dialog.querySelectorAll('button[command="--remove"]')) {
      if (button.hasAttribute('commandfor') && !boundRemoveButtons.has(button)) continue;
      if (item) {
        if (item.id) button.setAttribute('commandfor', item.id);
        else button.commandForElement = item;
        boundRemoveButtons.add(button);
      } else {
        button.commandForElement = null;
        button.removeAttribute('commandfor');
        boundRemoveButtons.delete(button);
      }
    }
  }

  function onClose(event) {
    const dialog = event.target;
    if (dialog.tagName !== 'DIALOG' || dialog.open) return;
    preparedDialogs.delete(dialog);
    const form = boundFormIn(dialog);
    for (const candidate of dialog.querySelectorAll('form')) releaseValidation(candidate);
    if (invokerTargets.has(form)) invokerTargets.set(form, null);
    bindDialogRemoveButtons(dialog, null);
  }

  function onCommand(event) {
    if (event.command === '--remove') {
      const item = event.target;
      if (item.hasAttribute?.('itemscope') && !event.defaultPrevented) {
        // Native commands do not bubble. Run after the item's cancellation
        // listeners, even if an earlier event stopped before our action ran.
        item.removeEventListener('command', onRemoveCommand);
        item.addEventListener('command', onRemoveCommand, { once: true, signal: removeListeners.signal });
      }
      return;
    }
    if (event.command !== 'show-modal' || event.target?.tagName !== 'DIALOG') return;
    const form = boundFormIn(event.target);
    if (!event.source || !form) return;
    try {
      const binding = formBinding(form);
      const { type, property, mode } = binding;
      const scope = invokerScope(event.source, type);
      let current;
      if (property === null) current = scope.value;
      else if (!boundPropertyTarget(scope, property, mode).append) current = scope.value[property];
      form.reset();
      if (current != null && !Array.isArray(current)) {
        for (const control of form.elements) {
          if (!control.name) continue;
          const field = typeof current === 'object' ? current[control.name] : control.name === property ? current : '';
          control.value = String(field ?? '');
        }
      }
      // Follow live replacements by ID. An item without an ID stays selected by identity.
      invokerTargets.set(form, { id: scope.id, scope });
      prepareValidation(form);
      checkFields(form, binding);
      bindDialogRemoveButtons(event.target, property === null ? scope : null);
      watchDisplays(event.target);
      form.dispatchEvent(new CustomEvent('microdata:prepared', {
        bubbles: true, detail: { scope, property },
      }));
    } catch (error) {
      if (!event.target.open) {
        releaseValidation(form);
        invokerTargets.set(form, null);
        bindDialogRemoveButtons(event.target, null);
      }
      event.preventDefault();
      form.dispatchEvent(new CustomEvent('microdata:formerror', {
        bubbles: true, detail: { error },
      }));
    }
  }

  function onSubmit(event) {
    const form = event.target;
    const declaration = formDeclaration(form);
    if (!declaration || event.defaultPrevented) return;
    const nativeMethod = event.submitter?.hasAttribute('formmethod') ? event.submitter.formMethod : form.method;
    if (nativeMethod !== 'dialog') event.preventDefault();
    try {
      const binding = formBinding(form, declaration);
      const { type, property, mode } = binding;
      const scope = scopeFor(form, type, document, invokerTargets.get(form));
      prepareValidation(form);
      const fieldError = checkFields(form, binding);
      if (fieldError) throw fieldError;
      const skipNative = event.submitter?.formNoValidate || (managedValidation.get(form) ?? form.noValidate);
      if (!skipNative && !form.reportValidity()) {
        event.preventDefault();
        return;
      }
      const data = fieldsFor(form, FormData);
      let item = scope;
      let created = false;
      if (property) {
        ({ item, created } = writeBoundProperty(scope, property, data, mode));
        if (item.hasAttribute('itemscope') && !item.id) item.id = `${property}-${randomUUID()}`;
        // Standalone forms can supply their own scope picker.
        const chooser = form.querySelector('[data-microdata-scope]');
        const selectedScope = chooser?.value;
        form.reset();
        if (chooser) chooser.value = selectedScope;
      } else {
        writeMicrodataFields(scope, data);
      }
      form.dispatchEvent(new CustomEvent('microdata:submitted', {
        bubbles: true, detail: { scope, property, item, data, created },
      }));
      // requestSubmit() can submit without the button that supplies formmethod="dialog".
      const dialog = form.closest('dialog');
      if (nativeMethod !== 'dialog' && dialog?.open) dialog.close();
    } catch (error) {
      event.preventDefault();
      const control = [...(form.elements ?? [])].find(element => element.name === error.property);
      setFieldError(control, error);
      control?.reportValidity?.();
      form.dispatchEvent(new CustomEvent('microdata:formerror', {
        bubbles: true, detail: { error },
      }));
    }
  }

  function refreshValidity(form, controls) {
    try {
      const binding = formBinding(form);
      if (!binding) return releaseValidation(form);
      prepareValidation(form);
      checkFields(form, binding, controls);
    } catch (error) {
      form.dispatchEvent(new CustomEvent('microdata:formerror', { bubbles: true, detail: { error } }));
    }
  }

  function onInput(event) {
    const control = event.target;
    if (control.name && control.form) refreshValidity(control.form, [control]);
  }

  function onReset(event) {
    const form = event.target;
    // A reset event precedes the browser's restoration of the default values.
    queueMicrotask(() => {
      if (event.defaultPrevented || !managedValidation.has(form)) return;
      refreshValidity(form);
    });
  }

  function onRemoveCommand(event) {
    if (event.command !== '--remove' || event.defaultPrevented) return;
    const item = event.target;
    if (!item.isConnected) return;
    const dialog = event.source?.closest('dialog');
    const root = occurrenceRoot(item);
    const source = dialog || root.parentElement;
    try {
      validateTransfer(root);
      root.remove();
      dialog?.close();
      document.dispatchEvent(new CustomEvent('microdata:removed', {
        detail: { item, selector: item.id ? `#${item.id}` : '', source },
      }));
    } catch (error) {
      document.dispatchEvent(new CustomEvent('microdata:removeerror', {
        detail: { error, source: event.source || source },
      }));
    }
  }

  upgradeRemoveButtons(document);
  const legacyObserver = MutationObserver && new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType === 1) upgradeRemoveButtons(node);
      }
    }
  });
  legacyObserver?.observe(document, { subtree: true, childList: true });
  document.addEventListener('submit', onSubmit);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onInput);
  document.addEventListener('reset', onReset);
  document.addEventListener('command', onCommand, true);
  document.addEventListener('close', onClose, true);
  return { stop() {
    document.removeEventListener('submit', onSubmit);
    document.removeEventListener('input', onInput);
    document.removeEventListener('change', onInput);
    document.removeEventListener('reset', onReset);
    for (const form of managedValidation.keys()) releaseValidation(form);
    document.removeEventListener('command', onCommand, true);
    removeListeners.abort();
    legacyObserver?.disconnect();
    document.removeEventListener('close', onClose, true);
    displayObserver?.disconnect();
    preparedDialogs.clear();
  } };
}

if (typeof document !== 'undefined') startForms();
