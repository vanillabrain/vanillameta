import { shapeOf } from './shape';

/** What someone sees of an element that is taken to another board, where the rules of its own board do not reach. */
export type Look = { html: string; sizes: { width: number; height: number }[] };

const INHERITED =
  'color font-family font-size font-weight font-style line-height letter-spacing text-align text-transform text-indent white-space word-break text-shadow list-style-type visibility border-collapse border-spacing fill stroke stroke-width stroke-linecap stroke-linejoin'.split(
    ' ',
  );
const OWN =
  'display position left top z-index float vertical-align box-sizing flex-direction flex-wrap flex-grow flex-shrink align-items align-content align-self justify-content justify-items justify-self row-gap column-gap grid-template-columns grid-template-rows grid-auto-flow grid-column grid-row margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left border-top border-right border-bottom border-left border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius background-color background-image background-size background-position background-repeat -webkit-background-clip box-shadow opacity overflow object-fit object-position text-decoration-line appearance table-layout clip-path filter mix-blend-mode transform rotate scale translate'.split(
    ' ',
  );

/** What a tag looks like when no rule speaks of it. Rules of a page do not reach into a shadow root. */
function plainLooks(section: Element) {
  const page = section.ownerDocument;
  const host = page.createElement('div');
  host.style.cssText = 'all:initial;position:absolute;visibility:hidden';
  section.append(host);
  const root = host.attachShadow({ mode: 'open' });
  const known = new Map<string, Record<string, string>>();
  const read = (element: Element) => {
    const style = page.defaultView.getComputedStyle(element);
    return Object.fromEntries([...INHERITED, ...OWN].map(name => [name, style.getPropertyValue(name)]));
  };
  return {
    of: (like: Element) => {
      if (!known.has(like.tagName)) {
        const probe = root.appendChild(page.createElementNS(like.namespaceURI, like.localName));
        known.set(like.tagName, read(probe));
      }
      return known.get(like.tagName);
    },
    done: () => host.remove(),
  };
}

export function lookOf(element: HTMLElement): Look {
  const copy = element.cloneNode(true) as HTMLElement;
  const pairs = [element, ...Array.from(element.querySelectorAll<HTMLElement>('*'))];
  const copies = [copy, ...Array.from(copy.querySelectorAll<HTMLElement>('*'))];
  const plain = plainLooks(element.closest('section'));
  const nothing = plain.of(element.ownerDocument.createElement('span'));
  const view = element.ownerDocument.defaultView;
  pairs.forEach((from, index) => {
    if (from.tagName === 'STYLE') return;
    const style = view.getComputedStyle(from);
    const around = index ? view.getComputedStyle(from.parentElement) : null;
    const usual = plain.of(from);
    const to = copies[index].style;
    for (const name of INHERITED) {
      const value = style.getPropertyValue(name);
      const isByTag = usual[name] !== nothing[name];
      if (value && (isByTag || value !== around?.getPropertyValue(name))) to.setProperty(name, value);
    }
    for (const name of OWN) {
      const value = style.getPropertyValue(name);
      const isPlace = name === 'left' || name === 'top';
      // Without a place of its own it stands where the layout puts it.
      if (!value || value === usual[name] || (isPlace && style.position === 'static')) continue;
      if (name.startsWith('border-') && [value, usual[name]].every(line => line.startsWith('0px'))) continue;
      to.setProperty(name, value);
    }
    // Only when it is not the colour of the words: that is what someone changes.
    const { color, webkitTextFillColor: filled } = style;
    if (filled && filled !== color) to.webkitTextFillColor = filled;
    if (style.boxSizing === 'content-box') to.boxSizing = 'content-box';
  });
  plain.done();
  // The rest is measured where it lands: a width that is written down would no longer follow its words.
  return { html: copy.outerHTML, sizes: pairs.map(shapeOf).map(({ width, height }) => ({ width, height })) };
}

/** Where the copy came out in another size, it gets the one that it had. */
export function keepSizes(element: HTMLElement, sizes: Look['sizes']) {
  [element, ...Array.from(element.querySelectorAll<HTMLElement>('*'))].forEach((item, index) => {
    const was = sizes[index];
    if (!was?.width || item.parentElement.closest('svg')) return;
    if (
      /^(inline|contents|none)$/.test(item.ownerDocument.defaultView.getComputedStyle(item).display) &&
      item.tagName !== 'IMG'
    )
      return;
    const now = shapeOf(item);
    if (Math.abs(now.width - was.width) > 0.5)
      Object.assign(item.style, { boxSizing: 'border-box', width: `${was.width}px` });
    if (Math.abs(shapeOf(item).height - was.height) > 0.5)
      Object.assign(item.style, { boxSizing: 'border-box', height: `${was.height}px` });
  });
}
