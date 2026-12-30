/**
 * How a slide deck is written, for the AI in the app and for MCP clients. The web app draws it without
 * scripts, people edit it by hand there, and the PowerPoint file is made from what the browser drew.
 */
export const SLIDES_RULES = [
  'Slides are HTML: one <style> with the rules that all slides share, then one <section id="s1">...</section> for each slide in order, and nothing else (no html, head or body tag). Every id is different and stays when a slide moves.',
  'A section is a fixed canvas of 1920 x 1080 px, already position: relative with overflow: hidden, font-family Pretendard and line-height 1.35. Use ordinary HTML and CSS in px (flex, grid, absolute). Margins are 128px. Give every section a background.',
  'No scripts, no outside files, no @import, no animations. Links do not open. Draw pictures as inline <svg>.',
  'People change a slide by hand: they click an element, drag it, resize it and retype its words. So put each piece of text in its own h1, h2, h3, p, li, td or div, keep a card and its words in one element, and write no words in ::before, ::after or inside an <svg>. The labels of a drawing are <p> elements placed over it. Words inside an <svg> cannot be edited, here or in PowerPoint.',
  'Style with classes, never by the place of a slide (no :nth-child on a section), because slides are moved, copied and removed.',
  'Speaker notes are plain text in one <aside>, the last child of its section. They are not drawn on the slide, but everyone who can open the deck can read them. <section hidden> is a slide that the person skips when presenting: keep it as it is.',
  'One idea a slide. Titles 56px to 72px, text 28px to 40px, nothing under 24px. Nothing shrinks to fit: a Korean letter is as wide as its font size, a Latin letter or digit about 0.56 of it. Work out the lines of each text so that nothing leaves its box or the slide, and split a slide that is too full.',
];
