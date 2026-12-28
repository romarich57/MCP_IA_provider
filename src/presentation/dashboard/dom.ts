type Child = Node | string | number | null | undefined | false;
type Props = Record<string, string | number | boolean | null | undefined | ((event: Event) => void)>;

/** Crée un élément. Le texte passe toujours par des nœuds texte : aucun contenu d'agent n'est interprété comme du HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (typeof value === 'function') element.addEventListener(name.replace(/^on/, ''), value);
    else if (name === 'value' && 'value' in element) (element as HTMLInputElement).value = String(value);
    else if (name === 'checked') (element as HTMLInputElement).checked = value === true;
    else element.setAttribute(name === 'className' ? 'class' : name, value === true ? '' : String(value));
  }
  append(element, children);
  return element;
}

export function append(parent: Element, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function fill(parent: Element, ...children: Child[]): void {
  parent.replaceChildren();
  append(parent, children);
}

export function button(label: string, onclick: () => unknown, className = ''): HTMLButtonElement {
  return h('button', { type: 'button', className, onclick: () => void onclick() }, label);
}

export function field(label: string, control: HTMLElement, hint = ''): HTMLLabelElement {
  return h('label', { className: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));
}

export function select(
  options: readonly (readonly [string, string])[],
  value: string,
  onchange?: (value: string) => void,
): HTMLSelectElement {
  const element = h('select', {}, ...options.map(([id, label]) => h('option', { value: id }, label)));
  element.value = value;
  if (onchange) element.addEventListener('change', () => onchange(element.value));
  return element;
}

export function toggle(label: string, checked: boolean, onchange: (checked: boolean) => void): HTMLInputElement {
  const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': label, checked });
  input.addEventListener('change', () => onchange(input.checked));
  return input;
}

export function empty(text: string): HTMLParagraphElement {
  return h('p', { className: 'empty' }, text);
}

export function heading(title: string, subtitle: string, ...actions: Child[]): HTMLElement {
  return h(
    'header',
    { className: 'page-head' },
    h('div', {}, h('h1', {}, title), h('p', {}, subtitle)),
    h('div', { className: 'actions' }, ...actions),
  );
}
