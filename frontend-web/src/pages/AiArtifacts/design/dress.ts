type Styled = HTMLElement | SVGElement;

/** Whether this stands on a board of a design. What a slide does stays as it is. */
export const isBoard = (element: Element) => element.ownerDocument.documentElement.dataset.surface === 'board';

/** The rules of a board may be `!important`. What someone changes by hand on such a board is written so too, to win. */
export const priorityOn = (section: Element | null) =>
  Array.from(section?.querySelectorAll('style') ?? []).some(({ textContent }) => /!\s*important/i.test(textContent))
    ? 'important'
    : '';
const mustWin = (element: Element) => isBoard(element) && !!priorityOn(element.closest('section'));

const cssName = (name: string) => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`).replace(/^webkit/, '-webkit');

/** Writes styles on an element, so that they are seen. */
export function dress(element: Styled, styles: Partial<Record<keyof CSSStyleDeclaration, string>>) {
  Object.assign(element.style, styles);
  if (!mustWin(element)) return;
  for (const [name, value] of Object.entries(styles)) element.style.setProperty(cssName(name), value, 'important');
}

/** The same for all styles that are already written in `root`. */
export function keepDressed(root: Styled) {
  if (!mustWin(root)) return;
  for (const { style } of [root, ...Array.from(root.querySelectorAll<Styled>('*'))])
    for (const name of Array.from(style)) style.setProperty(name, style.getPropertyValue(name), 'important');
}

const wordsIn = (element: Element) => {
  const words: Node[] = [];
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  while (walker.nextNode()) if (walker.currentNode.textContent.trim()) words.push(walker.currentNode);
  return words;
};

/** After the browser gave marked words a style: what holds nothing but marked words must not say otherwise. */
export function dressMarked(box: HTMLElement, name: keyof CSSStyleDeclaration, value: string) {
  const marks = box.ownerDocument.getSelection();
  if (!marks?.rangeCount || !mustWin(box)) return;
  const range = marks.getRangeAt(0);
  const isMarked = (words: Node) =>
    range.comparePoint(words, 0) >= 0 && range.comparePoint(words, words.textContent.length) <= 0;
  for (const item of Array.from(box.querySelectorAll<HTMLElement>('*'))) {
    const words = wordsIn(item);
    if (words.length && words.every(isMarked)) dress(item, { [name]: value });
  }
}
