export type Side = 'top' | 'right' | 'bottom' | 'left';
type Edges = Record<Side, number>;

const SIDEWAYS_PX = 2;
/** How much of a line's height is empty above and below its letters. */
const LINE_PART = 1 / 4;

const inside = (a: Edges, b: Edges): Edges => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

/** The sides at which words, fields or tables go on past the edge of a board. Pictures and shapes often do on purpose. */
export function cutOff(page: Document): Side[] {
  const board = page.querySelector<HTMLElement>('body>section');
  const edge = board.getBoundingClientRect();
  const lookOf = (element: Element) => page.defaultView.getComputedStyle(element);
  const found = new Set<Side>();

  const look = (from: Element, rects: DOMRectList, line?: number) => {
    if (!rects.length || lookOf(from).visibility !== 'visible') return;
    // What a box on the board hides is not cut by the edge. A line further away than the board is large was put aside.
    let shown: Edges = {
      left: edge.left - edge.width,
      top: edge.top - edge.height,
      right: edge.right + edge.width,
      bottom: edge.bottom + edge.height,
    };
    for (let element = from; element !== board; element = element.parentElement) {
      const { opacity, overflowX, overflowY } = lookOf(element);
      if (Number(opacity) === 0) return;
      if (overflowX !== 'visible' || overflowY !== 'visible') shown = inside(shown, element.getBoundingClientRect());
    }
    for (const rect of Array.from(rects)) {
      const { left, top, right, bottom } = inside(rect, shown);
      const upright = (line ?? rect.height) * LINE_PART;
      if (right - left > 1 && bottom - top > 1) {
        if (edge.left - left > SIDEWAYS_PX) found.add('left');
        if (right - edge.right > SIDEWAYS_PX) found.add('right');
        if (edge.top - top > upright) found.add('top');
        if (bottom - edge.bottom > upright) found.add('bottom');
      }
    }
  };

  const texts = page.createTreeWalker(board, NodeFilter.SHOW_TEXT);
  const range = page.createRange();
  while (texts.nextNode()) {
    const node = texts.currentNode;
    if (node.textContent.trim() && !node.parentElement.closest('style, svg, select, textarea')) {
      range.selectNodeContents(node);
      look(node.parentElement, range.getClientRects());
    }
  }
  board.querySelectorAll('input, select, textarea, button, table').forEach(element => {
    look(element, element.getClientRects(), parseFloat(lookOf(element).fontSize) * 1.2);
  });
  return (['top', 'right', 'bottom', 'left'] as const).filter(side => found.has(side));
}
