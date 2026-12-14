import { propertiesOfSchema, schemaByType } from './schema-properties.mjs';
import { validatePropertyValue } from './schemas.mjs';

const fieldMessages = new WeakMap();

// A property action can address either a scalar or an item with its own named fields.
function fieldProperties(document, { type, property }) {
  const properties = propertiesOfSchema(schemaByType(type, document));
  if (property === null) return properties;
  const bound = properties.get(property);
  const nested = schemaByType(bound?.type, document);
  if (nested) return propertiesOfSchema(nested);
  return bound ? new Map([[property, bound]]) : new Map();
}

export function setFieldError(control, error) {
  if (!control?.setCustomValidity) return;
  const previous = fieldMessages.get(control);
  const message = error?.reason ?? error?.message ?? '';
  // Another listener may have supplied a custom error of its own.
  if (!control.willValidate && control.validity.customError) return;
  if (control.validity.customError && control.validationMessage !== previous) {
    fieldMessages.delete(control);
    return;
  }
  if (message || previous) control.setCustomValidity(message);
  if (message) fieldMessages.set(control, message);
  else fieldMessages.delete(control);
}

export function checkFields(form, binding, controls = form.elements) {
  const properties = fieldProperties(form.ownerDocument, binding);
  let firstError;
  for (const control of controls) {
    const property = properties.get(control.name);
    let error;
    if (property && control.willValidate && control.matches('input, textarea, select')
        && !['button', 'submit', 'image', 'reset', 'file'].includes(control.type)
        && (!['radio', 'checkbox'].includes(control.type) || control.checked)) {
      try { validatePropertyValue(property, control.value); }
      catch (failure) { error = failure; }
    }
    setFieldError(control, error);
    firstError ??= error;
  }
  return firstError;
}
