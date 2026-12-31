import { DESIGN_FONTS, DESIGN_LIMITS } from './design/design-rules';

const { characters, boards, side, name } = DESIGN_LIMITS;
const fonts = DESIGN_FONTS.map(
  ({ family, use, weights }) => `'${family}' (${use}; weight ${weights.join(' or ')})`,
).join(', ');

/** How a design is written, for the AI in the app and for MCP clients. design-boards.ts refuses the rest. */
export const DESIGN_RULES = [
  `A design is one or more boards: <section id="b1" data-name="A" data-width="1080" data-height="1350"><style>...</style>...</section>, one after the other, and nothing outside the sections (no html, head, body, title or shared <style>). At most ${boards} boards and ${characters.toLocaleString(
    'en',
  )} characters in all. data-width and data-height are whole px from ${side.min} to ${
    side.max
  }. Every id is different, starts with a letter and stays when a board changes. data-name is the short name people see, at most ${name} characters. No <section> inside a board. Close every element inside its own board, inner ones first: only end tags that HTML lets you leave out, such as </li>, </p> and </td>, may be missing.`,
  'Without a number in the request make one board, and offer more drafts in your reply. Several drafts of one thing differ in idea and layout, not only in colour.',
  'The <style> stands inside its section and reaches only that board. Each board stands alone. In its CSS write section for the board itself.',
  'Sizes, unless the person asks for another: poster 1080 x 1350, A4 794 x 1123, A3 1123 x 1587, phone screen 390 x 844, web screen 1440 x 900.',
  'A section is already position: relative with overflow: hidden, font-family Pretendard and line-height 1.35, and always has the size of its data-width and data-height. Use ordinary HTML and CSS in px. No scripts, on... handlers, outside files, @import, @font-face, animations or @keyframes. Links do not open.',
  'People change a board by hand: they click an element, drag it, resize it and retype its words. So put each piece of text in an element of its own, place the large pieces with position: absolute and use flex or grid only inside them. Write no words in ::before, ::after or inside an <svg>: those cannot be edited.',
  'button, input, select, textarea and label are only drawn, nobody can use them. Draw checkboxes and radios yourself with appearance: none.',
  'A date, place, price, name or contact that the person did not give stays a slot that people see and fill in, such as [장소] or [date] in the language of the request. Never invent one, and say in your reply which slots are left. Only sample data inside a mock-up of a screen may be made up, and then the title ends with (example) in the language of the request.',
  `Fonts besides Pretendard: ${fonts}. Always write Pretendard, sans-serif after the name, as in font-family: '${DESIGN_FONTS[0].family}', Pretendard, sans-serif.`,
  'Nothing shrinks to fit: a Korean letter is as wide as its font size, a Latin letter or digit about 0.56 of it. Work out the lines of each text so that nothing leaves its box or passes the edge of the board. Keep all the boards of one answer together under about 36,000 characters.',
];
