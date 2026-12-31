import { expect, it } from 'vitest';
import {
  deckText,
  finishedSlides,
  freeId,
  isSkipped,
  namedImages,
  nameOf,
  notesOf,
  readDeck,
  readSlide,
  setNotes,
  withSkipped,
} from './deck';
import { slidePage } from './slidePage';

const picture = 'data:image/png;base64,iVBORw0KGgo=';
const slide = (html: string) => readDeck(`<section>${html}</section>`).slides[0];

it('reads the shared rules and one slide for each outer section, and writes them back the same', () => {
  const deck = readDeck(
    '<!DOCTYPE html><html><head><style>h1{color:red}</style></head><body><p>stray</p><section id="s1"><h1>가</h1><section>안</section></section><section id="s2">나</section></body></html>',
  );
  expect(deck.style).toBe('h1{color:red}');
  expect(deck.slides).toEqual([
    '<section id="s1"><h1>가</h1><section>안</section></section>',
    '<section id="s2">나</section>',
  ]);
  expect(readDeck(deckText(deck))).toEqual(deck);
});

it('keeps nothing that could run, load or lead away', () => {
  const kept = slide(
    `<script>steal()</script><iframe src="https://x.test"></iframe><p onclick="go()" contenteditable="true">글</p>` +
      `<img src="https://x.test/a.png" srcset="https://x.test/b.png 2x" onerror="go()"><img src="${picture}"><img src="vm-image:0123456789abcdef">` +
      `<a href="javascript:go()">가</a><a href="https://x.test">나</a><a href="#s2">다</a><form action="/x"><b>안쪽 글</b></form>` +
      `<svg onload="go()"><use href="https://x.test#a"></use><use href="#b"></use><foreignObject><p>x</p></foreignObject><animate attributeName="href"></animate><script>go()</script></svg>`,
  );
  expect(kept).not.toMatch(
    /script|iframe|https:|onclick|onerror|onload|srcset|javascript|contenteditable|foreignObject|animate|form/i,
  );
  expect(kept).toContain(`<img src="${picture}">`);
  expect(kept).toContain('<img src="vm-image:0123456789abcdef">');
  expect(kept).toContain('<b>안쪽 글</b>');
  expect(kept).toContain('<use href="#b">');
});

it.each(['icon:star', '图标', 'étoile', 'i/star', '아이콘'])('keeps the icon %s that a slide draws again', name => {
  const icon = `<svg><symbol id="${name}"><path d="M0 0"></path></symbol><use href="#${name}"></use></svg>`;
  expect(slide(icon)).toContain(`<use href="#${name}">`);
});

it('lets the shared rules end nothing but themselves', () => {
  const odd =
    '<svg><style>&lt;/style&gt;&lt;a href="https://x.test"&gt;나가기&lt;/a&gt;</style></svg><section><p>글</p></section>';
  const { style } = readDeck(odd);
  expect(style).not.toContain('</');
  const page = new DOMParser().parseFromString(slidePage(style), 'text/html');
  expect(page.querySelector('a')).toBeNull();
  expect(readDeck(deckText(readDeck(odd))).style).toBe(style);
});

it('reads notes as lines, writes them as text and takes them away when they are empty', () => {
  expect(notesOf('<section><p>본문</p><aside><p>첫 줄</p><p>둘<br>셋</p></aside></section>')).toBe('첫 줄\n둘\n셋');
  const section = readSlide('<section><p>본문</p></section>');
  setNotes(section, '가 <b>\n나');
  expect(section.outerHTML).toBe('<section><p>본문</p><aside>가 &lt;b&gt;<br>나</aside></section>');
  expect(notesOf(section.outerHTML)).toBe('가 <b>\n나');
  setNotes(section, '');
  expect(section.outerHTML).toBe('<section><p>본문</p></section>');
});

it('names, marks and numbers slides', () => {
  expect(nameOf('<section><p>작은 글</p><h2> 큰\n제목 </h2><aside>메모</aside></section>')).toBe('큰 제목');
  expect(nameOf('<section><p>글만</p><aside>메모</aside></section>')).toBe('글만');
  const skipped = withSkipped('<section id="s1">가</section>', true);
  expect(isSkipped(skipped)).toBe(true);
  expect(withSkipped(skipped, false)).toBe('<section id="s1">가</section>');
  expect(freeId(['<section id="s1"></section>', '<section id="s3"></section>'])).toBe('s4');
});

it('saves the name of a picture and not the picture', () => {
  expect(namedImages(`<section><img src="${picture}"></section>`, { '0123456789abcdef': picture })).toBe(
    '<section><img src="vm-image:0123456789abcdef"></section>',
  );
});

it('shows an answer up to its last finished slide', () => {
  expect(finishedSlides('<style>a{}</style><section>가')).toBeNull();
  expect(finishedSlides('<section>가</section><section>나</SECTION><section>다')).toBe(
    '<section>가</section><section>나</SECTION>',
  );
});
