import { fixedAt, framePage } from '../slides/slidePage';
import type { BoardSize } from './boards';
import { DESIGN_FONTS } from './rules';

/** Fields that are only drawn. Not while editing, where they are found by the place that is pressed. */
const INERT = 'input,select,textarea,button,option{pointer-events:none!important}\n';

/** The page inside the frame of one board, kept apart like a slide. `data-surface` tells shared code what it is. */
export const boardPage = (size: BoardSize, { reader }: { reader?: boolean } = {}) =>
  framePage({
    root: ' data-surface="board"',
    moreFonts: true,
    policy: "; form-action 'none'",
    base: '\n*{font-synthesis-weight:none}',
    always: fixedAt(size, reader ? INERT : ''),
  });

const familiesIn = (html: string) =>
  DESIGN_FONTS.map(({ family }) => family).filter(family => html.toLowerCase().includes(family.toLowerCase()));

/** Gives a page the fonts that are named in `html`. Of each the browser loads only the letters that it draws. */
export async function putFaces(page: Document, html: string) {
  const isMissing = (family: string) => !page.querySelector(`style[data-faces="${family}"]`);
  if (!familiesIn(html).some(isMissing)) return;
  const { facesOf } = await import('./fontFiles');
  // Asked again, because another call may have come first meanwhile.
  for (const family of familiesIn(html).filter(isMissing)) {
    const style = page.createElement('style');
    style.dataset.faces = family;
    style.textContent = facesOf(family);
    page.head.append(style);
  }
}

const plainName = (family: string) => family.replace(/^["']|["']$/g, '');

/** Waits for everything that decides how a board looks. Returns the fonts that did not come. */
export async function boardDrawn(page: Document): Promise<string[]> {
  const html = page.body.innerHTML;
  const isPut = await putFaces(page, html).then(
    () => true,
    () => false,
  );
  // Words ask for their font only when they are laid out; until then `ready` is already settled.
  page.body.getBoundingClientRect();
  await page.fonts?.ready;
  // Chrome leaves the words of a select where they stood before the font came. Laid out anew, they stand right.
  page.querySelectorAll('select').forEach(field => {
    const { display } = field.style;
    field.style.display = 'none';
    field.getBoundingClientRect();
    field.style.display = display;
    if (!field.getAttribute('style')) field.removeAttribute('style');
  });
  await Promise.all(Array.from(page.images).map(image => image.decode?.().catch(() => undefined)));
  const failed = Array.from(page.fonts ?? [])
    .filter(({ status }) => status === 'error')
    .map(({ family }) => plainName(family));
  const missing = isPut ? [] : familiesIn(html).filter(family => !page.querySelector(`style[data-faces="${family}"]`));
  return Array.from(new Set([...failed, ...missing]));
}
