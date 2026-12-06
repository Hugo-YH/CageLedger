type TextElement = HTMLInputElement | HTMLTextAreaElement;

function isNativeAttribute(name: string) {
  return name.startsWith("aria-") || name.startsWith("data-");
}

export function mobileFieldProps<T extends object>(props: T): T {
  return Object.fromEntries(Object.entries(props).filter(([name]) => !isNativeAttribute(name))) as T;
}

// Mobile forwards only a subset of ARIA attributes to its native field.
export function syncNativeField(field: TextElement | null | undefined, props: object) {
  if (!field) return;
  for (const attribute of field.getAttributeNames()) {
    if (attribute.startsWith("aria-") && !Object.hasOwn(props, attribute)) field.removeAttribute(attribute);
  }
  for (const [attribute, value] of Object.entries(props)) {
    if (!isNativeAttribute(attribute)) continue;
    if (value == null) field.removeAttribute(attribute);
    else field.setAttribute(attribute, String(value));
  }
}
