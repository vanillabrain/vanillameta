import { DESIGN_LIMITS } from './design/design-rules';

const { characters, boards, side, name } = DESIGN_LIMITS;

/** How a design is written, for the AI in the app and for MCP clients. design-boards.ts refuses the rest. */
export const DESIGN_RULES = [
  `A design is one or more boards: <section id="b1" data-name="A" data-width="1080" data-height="1350"><style>...</style>...</section>, one after the other, and nothing outside the sections (no html, head, body, title or shared <style>). At most ${boards} boards and ${characters.toLocaleString(
    'en',
  )} characters in all. data-width and data-height are whole px from ${side.min} to ${
    side.max
  }. Every id is different, starts with a letter and stays when a board changes. data-name is the short name people see, at most ${name} characters. No <section> inside a board.`,
  'The <style> stands inside its section and reaches only that board. Each board stands alone. In its CSS write section for the board itself.',
  'A section is already position: relative with overflow: hidden, font-family Pretendard and line-height 1.35, and always has the size of its data-width and data-height. Use ordinary HTML and CSS in px. No scripts, on... handlers, outside files, @import, @font-face, animations or @keyframes. Links do not open.',
];
