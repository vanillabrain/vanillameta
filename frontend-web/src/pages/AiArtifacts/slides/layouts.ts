import { Deck } from './deck';

export const LAYOUTS = ['title', 'bullets', 'table', 'quote', 'blank'] as const;
export type Layout = (typeof LAYOUTS)[number];
/** The words that stand in a new slide until someone types their own. */
export type Words = Record<'title' | 'subtitle' | 'heading' | 'point' | 'column' | 'value' | 'quote' | 'source', string>;
/** How the slide next to it looks, so that a new one fits in. */
export type Look = { background: string; color: string; accent: string };

export const PLAIN: Look = { background: '#ffffff', color: '#182230', accent: '#4f46e5' };

const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function newSlide(layout: Layout, words: Words, { background, color, accent }: Look, id: string) {
  const say = (key: keyof Words) => escaped(words[key]);
  const heading = `<h2 style="position: absolute; left: 128px; top: 112px; width: 1664px; margin: 0; font-size: 64px; font-weight: 700">${say(
    'heading',
  )}</h2>`;
  const cell = (tag: 'th' | 'td', text: string) =>
    `<${tag} style="padding: 24px; text-align: left; border-bottom: 2px solid rgba(128, 128, 128, 0.4); font-weight: ${
      tag === 'th' ? 700 : 400
    }">${text}</${tag}>`;
  const body = {
    title: `<div style="position: absolute; left: 128px; top: 380px; width: 120px; height: 12px; background: ${accent}"></div>
  <h1 style="position: absolute; left: 128px; top: 428px; width: 1664px; margin: 0; font-size: 104px; font-weight: 800; line-height: 1.2">${say(
    'title',
  )}</h1>
  <p style="position: absolute; left: 128px; top: 596px; width: 1664px; margin: 0; font-size: 40px">${say('subtitle')}</p>`,
    bullets: `${heading}
  <ul style="position: absolute; left: 128px; top: 280px; width: 1664px; margin: 0; padding-left: 48px; font-size: 40px; line-height: 1.8">
    <li>${say('point')}</li>
    <li>${say('point')}</li>
    <li>${say('point')}</li>
  </ul>`,
    table: `${heading}
  <table style="position: absolute; left: 128px; top: 280px; width: 1664px; border-collapse: collapse; table-layout: fixed; font-size: 32px">
    <tr>${[1, 2, 3].map(number => cell('th', `${say('column')} ${number}`)).join('')}</tr>
${[1, 2, 3].map(() => `    <tr>${[1, 2, 3].map(() => cell('td', say('value'))).join('')}</tr>`).join('\n')}
  </table>`,
    quote: `<p style="position: absolute; left: 224px; top: 360px; width: 1472px; margin: 0; font-size: 72px; font-weight: 700; text-align: center">${say(
      'quote',
    )}</p>
  <p style="position: absolute; left: 224px; top: 640px; width: 1472px; margin: 0; font-size: 36px; text-align: center">${say(
    'source',
  )}</p>`,
    blank: '',
  }[layout];
  return `<section id="${id}" style="background: ${background}; color: ${color}">
  ${body}
</section>`;
}

/** A deck that someone starts by hand. */
export const firstDeck = (words: Words): Deck => ({
  style: '',
  slides: [
    newSlide('title', words, { background: '#1e2a4a', color: '#ffffff', accent: '#f5b841' }, 's1'),
    newSlide('bullets', words, PLAIN, 's2'),
  ],
});
