import { ShownImages, withImages } from '../shownImages';
import { Deck, isSkipped, nameOf, notesOf, readSlide, SLIDE } from './deck';
import { sectionOf } from './edit';
import { DrawnSlide, drawnSlide } from './slideXml';
import { measureSlide } from './measure';
import { drawn, slidePage } from './slidePage';

/** A frame that nobody sees, at full size: a hidden one would have no sizes to read. */
function frameOf(source: string, sandbox: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', sandbox);
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;left:-${SLIDE.width * 2}px;top:0;width:${SLIDE.width}px;height:${
    SLIDE.height
  }px;border:0`;
  return new Promise<HTMLIFrameElement>(resolve => {
    frame.onload = () => resolve(frame);
    frame.srcdoc = source;
    document.body.append(frame);
  });
}

const visible = (slide: string, images: ShownImages) => {
  const section = readSlide(slide);
  section.removeAttribute('hidden');
  return withImages(section.outerHTML, images);
};

/** Each slide drawn, measured and written for PowerPoint. A skipped slide is hidden there too. */
export async function drawnDeck(deck: Deck, images: ShownImages): Promise<DrawnSlide[]> {
  const frame = await frameOf(slidePage(deck.style), 'allow-same-origin');
  try {
    const page = frame.contentDocument;
    const slides: DrawnSlide[] = [];
    const head = page.head.innerHTML;
    for (const slide of deck.slides) {
      // What the last slide was measured with is gone again.
      page.head.innerHTML = head;
      page.body.innerHTML = visible(slide, images);
      /* eslint-disable no-await-in-loop */
      await drawn(page);
      slides.push({
        ...drawnSlide(await measureSlide(sectionOf(page))),
        title: nameOf(slide),
        notes: notesOf(slide),
        hidden: isSkipped(slide),
      });
      /* eslint-enable no-await-in-loop */
    }
    return slides;
  } finally {
    frame.remove();
  }
}

const PAPER = `@page{size:${SLIDE.width}px ${SLIDE.height}px;margin:0}
*{print-color-adjust:exact;-webkit-print-color-adjust:exact}
body>section{break-after:page;break-inside:avoid}
body>section:last-child{break-after:auto}`;
/** Longer than anyone looks at a print window; a browser that never says it is done must not keep every deck. */
const PRINT_MS = 10 * 60_000;

/** One slide on each page, without the skipped ones, through the print window of the browser. */
export async function printDeck(deck: Deck, images: ShownImages, title: string) {
  const slides = deck.slides.filter(slide => !isSkipped(slide));
  const body = (slides.length ? slides : deck.slides).map(slide => visible(slide, images)).join('\n');
  const frame = await frameOf(slidePage(deck.style, { body, more: PAPER }), 'allow-same-origin allow-modals');
  const page = frame.contentWindow;
  // The browser offers it as the name of the file.
  page.document.title = title;
  await drawn(page.document);
  const gone = () => frame.remove();
  page.addEventListener('afterprint', () => setTimeout(gone));
  setTimeout(gone, PRINT_MS);
  page.focus();
  page.print();
}
