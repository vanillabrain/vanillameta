import { SaxesParser } from 'saxes';

type Attribute = { name: string; local: string; uri: string; value: string };

/** The little of a DOM element that reading an Office file takes. A worker has no DOMParser. */
export class XmlElement {
  readonly children: XmlElement[] = [];
  /** Its own words. Those of Office files stand in elements that hold nothing else. */
  textContent = '';

  constructor(
    readonly localName: string,
    readonly namespaceURI: string,
    readonly attributes: Attribute[],
    readonly parentElement: XmlElement | null,
  ) {}

  getAttribute(name: string): string | null {
    return this.attributes.find(item => item.name === name)?.value ?? null;
  }

  getAttributeNS(uri: string, local: string): string | null {
    return this.attributes.find(item => item.uri === uri && item.local === local)?.value ?? null;
  }

  /** Every element inside with this name, or every one at all, in the order of the file. */
  all(name?: string, found: XmlElement[] = []): XmlElement[] {
    this.children.forEach(child => {
      if (name === undefined || child.localName === name) found.push(child);
      child.all(name, found);
    });
    return found;
  }

  remove(): void {
    const siblings = this.parentElement?.children;
    if (siblings?.includes(this)) siblings.splice(siblings.indexOf(this), 1);
  }
}

/** The outermost element of a well-formed file. Anything else throws. */
export function parseXml(text: string): XmlElement {
  let root: XmlElement | null = null;
  let open: XmlElement | null = null;
  const parser = new SaxesParser({ xmlns: true });
  parser.on('opentag', ({ local, uri, attributes }) => {
    const element: XmlElement = new XmlElement(local, uri, Object.values(attributes), open);
    if (open) open.children.push(element);
    else root = element;
    open = element;
  });
  parser.on('closetag', () => {
    open = open?.parentElement ?? null;
  });
  const addText = (words: string) => {
    if (open) open.textContent += words;
  };
  parser.on('text', addText);
  parser.on('cdata', addText);
  parser.write(text).close();
  if (!root) throw new Error('No element');
  return root;
}
