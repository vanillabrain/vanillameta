import { dress } from './dress';

/** Where something stands on a board when it, or something around it, may be turned, scaled or skewed. */
type Point = { x: number; y: number };
/** The part of a transform that turns and scales: x' = a·x + c·y, y' = b·x + d·y. */
export type Linear = [a: number, b: number, c: number, d: number];
/** `width` and `height` along the element itself, and its middle on the board. */
export type Shape = { width: number; height: number; x: number; y: number; linear: Linear };

const SAME: Linear = [1, 0, 0, 1];
const styleOf = (element: Element) => element.ownerDocument.defaultView.getComputedStyle(element);
const px = (value: string) => parseFloat(value) || 0;

export const through = ([a, b, c, d]: Linear, { x, y }: Point): Point => ({ x: a * x + c * y, y: b * x + d * y });
const times = (outer: Linear, [a, b, c, d]: Linear): Linear => {
  const first = through(outer, { x: a, y: b });
  const second = through(outer, { x: c, y: d });
  return [first.x, first.y, second.x, second.y];
};
/** Back from the board to the axes of the element. */
export function back([a, b, c, d]: Linear, point: Point): Point {
  const size = a * d - b * c;
  // Turned out of sight: there is no way back.
  if (Math.abs(size) < 1e-6) return point;
  return through([d / size, -b / size, -c / size, a / size], point);
}

function ownLinear(element: Element): Linear {
  const { rotate = 'none', scale = 'none', transform = 'none' } = styleOf(element);
  let linear = SAME;
  const angle = /(-?[\d.e-]+)deg/.exec(rotate);
  // Around x or y it would turn out of the board, which is drawn flat.
  if (angle && !/^[xy] /.test(rotate)) {
    const turn = (Number(angle[1]) * Math.PI) / 180;
    linear = [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn)];
  }
  const [wide, high = wide] = scale === 'none' ? [] : scale.split(' ').map(Number);
  if (wide !== undefined) linear = times(linear, [wide, 0, 0, high]);
  const parts = /^matrix(3d)?\((.*)\)$/.exec(transform);
  if (parts) {
    const values = parts[2].split(',').map(Number);
    linear = times(linear, (parts[1] ? [0, 1, 4, 5] : [0, 1, 2, 3]).map(at => values[at]) as Linear);
  }
  return linear;
}

/** Of the element and everything around it on the board. */
export function linearOf(element: Element): Linear {
  let linear = SAME;
  for (let up = element; up && up.tagName !== 'SECTION' && up.tagName !== 'BODY'; up = up.parentElement)
    linear = times(ownLinear(up), linear);
  return linear;
}

/** The height of a table in CSS is without its caption, and its box is with it. */
export function captionHeight(element: Element) {
  const caption = element.tagName === 'TABLE' && (element as HTMLTableElement).caption;
  if (!caption) return 0;
  const { marginTop, marginBottom } = styleOf(caption);
  return caption.offsetHeight + px(marginTop) + px(marginBottom);
}

export function shapeOf(element: Element): Shape {
  const linear = linearOf(element);
  const box = element.getBoundingClientRect();
  const shape = { width: box.width, height: box.height, x: box.left + box.width / 2, y: box.top + box.height / 2, linear };
  if (linear.every((value, index) => Math.abs(value - SAME[index]) < 1e-4)) return shape;
  const style = styleOf(element);
  const around = (sides: string[]) =>
    style.boxSizing === 'border-box'
      ? 0
      : sides.reduce((sum, side) => sum + px(style[`padding${side}`]) + px(style[`border${side}Width`]), 0);
  const width = px(style.width) + around(['Left', 'Right']);
  const height = px(style.height) + around(['Top', 'Bottom']) + captionHeight(element);
  return width && height ? { ...shape, width, height } : shape;
}

/** A point of the element: 0 is its middle, -1 and 1 are its sides. */
export function pointOf({ width, height, x, y, linear }: Shape, side: Point): Point {
  const from = through(linear, { x: (side.x * width) / 2, y: (side.y * height) / 2 });
  return { x: x + from.x, y: y + from.y };
}

type Edges = [left: number, top: number, right: number, bottom: number];
type Placed = { read: () => Edges | null; was: Edges };
const isOut = (element: Element) => /absolute|fixed/.test(styleOf(element).position);

const edgesOf = (node: Node): Edges | null => {
  let target: Element | Range = node as Element;
  if (node.nodeType === 3) {
    target = node.ownerDocument.createRange();
    target.selectNodeContents(node);
  }
  const { left, top, right, bottom } = target.getBoundingClientRect();
  return right > left || bottom > top ? [left, top, right, bottom] : null;
};

/** What stands before and after the element in the part of the board that its layout can reach. */
function neighbours(element: Element) {
  let root = element.parentElement;
  while (root.tagName !== 'SECTION' && !isOut(root)) root = root.parentElement;
  const before: Placed[] = [];
  const after: Placed[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, 5);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.contains(element) || element.contains(node) || node.parentElement.closest('style, svg')) continue;
    if (node.nodeType === 3 && !(node.textContent.trim() && node.parentElement.contains(element))) continue;
    const was = edgesOf(node);
    const isAfter = element.compareDocumentPosition(node) & 4;
    if (was) (isAfter ? after : before).push({ read: () => edgesOf(node) ?? was, was });
  }
  const inside = linearOf(element.parentElement);
  const whole = edgesOf(root);
  /** How far the one that went the farthest went, along the axes of the layout. */
  const farthest = (items: Placed[], axis: 'x' | 'y') =>
    items.reduce((most, { read, was }) => {
      const now = read();
      const by = [0, 2].map(at => back(inside, { x: now[at] - was[at], y: now[at + 1] - was[at + 1] })[axis]);
      return by.reduce((far, value) => (Math.abs(value) > Math.abs(far) ? value : far), most);
    }, 0);
  const side = (at: 0 | 2, axis: 'x' | 'y') => {
    const now = edgesOf(root) ?? whole;
    return back(inside, { x: now[at] - whole[at], y: now[at + 1] - whole[at + 1] })[axis];
  };
  return (axis: 'x' | 'y') => ({
    before: before.length ? farthest(before, axis) : side(0, axis),
    after: after.length ? farthest(after, axis) : side(2, axis),
  });
}

const NEAR = 0.2;
const TRIES = 8;

/** Finds the margin at which `off` is nothing. Margins that lie over each other swallow the first px of a change. */
function settle(set: (value: number) => void, first: number, off: () => number) {
  let value = first;
  let best = { value, by: Infinity };
  let last: { value: number; by: number } | null = null;
  for (let tries = 0; tries < TRIES; tries += 1) {
    set(value);
    const by = off();
    if (Math.abs(by) < Math.abs(best.by)) best = { value, by };
    if (Math.abs(by) < NEAR) return;
    const slope = last && (by - last.by) / (value - last.value);
    const next = !last ? value - by : slope > 0.05 ? value - by / slope : value + 2 * (value - last.value);
    last = { value, by };
    value = next;
  }
  set(best.value);
}

/**
 * Changes the size of the element and leaves its place in the layout as large as it was, as `translate` does for a
 * move: what grows lies over its neighbours instead of pushing them.
 */
export function keepPlace(element: HTMLElement | SVGElement, change: () => void) {
  if (isOut(element)) {
    change();
    return;
  }
  const { display, marginRight, marginBottom, marginTop } = styleOf(element);
  const was = shapeOf(element);
  const moved = neighbours(element);
  change();
  const set = (side: 'marginRight' | 'marginBottom' | 'marginTop') => (value: number) => {
    dress(element, { [side]: `${Math.round(value * 100) / 100}px` });
  };
  const off = (axis: 'x' | 'y') => () => {
    const { before, after } = moved(axis);
    return after - before;
  };
  const wider = shapeOf(element).width - was.width;
  if (Math.abs(wider) > 0.01) settle(set('marginRight'), px(marginRight) - wider, off('x'));
  const higher = shapeOf(element).height - was.height;
  if (Math.abs(higher) < 0.01) return;
  const below = px(marginBottom) - higher;
  settle(set('marginBottom'), below, off('y'));
  // The line of writing that it stands in keeps its height below. What is left to take is above.
  const left = off('y')();
  if (/^inline/.test(display) && Math.abs(left) > NEAR) settle(set('marginTop'), px(marginTop) - left, off('y'));
  // Things that stand on one line of writing went along with the line of this one.
  const { before, after } = moved('y');
  const line = Math.abs(before) > NEAR && Math.abs(after) > NEAR ? after : 0;
  if (!line) return;
  set('marginTop')(px(element.style.marginTop || marginTop) - line);
  settle(set('marginBottom'), px(element.style.marginBottom) + line, off('y'));
}
