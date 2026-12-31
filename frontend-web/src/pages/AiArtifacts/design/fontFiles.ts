import { DESIGN_FONTS } from './rules';

/** Loaded only when a board names one of these fonts. The packages cut each font into about 120 files by letters. */
const RULES = import.meta.glob<string>(
  '/node_modules/@fontsource/{black-han-sans,do-hyeon,gaegu,gowun-batang,jua}/{400,700}.css',
  { query: '?raw', import: 'default', eager: true },
);
/** `no-inline`: a small file would become a data: address, which the frame of a board does not load as a font. */
const FILES = import.meta.glob<string>(
  [
    '/node_modules/@fontsource/{black-han-sans,do-hyeon,gaegu,gowun-batang,jua}/files/*-{400,700}-normal*.woff2',
    '!/node_modules/@fontsource/*/files/*-korean-*-normal.woff2',
  ],
  { query: '?url&no-inline', import: 'default', eager: true },
);

const folderOf = (family: string) => `/node_modules/@fontsource/${family.toLowerCase().replace(/ /g, '-')}/`;

/** The @font-face rules of one font, in all of its weights. */
export function facesOf(family: string) {
  const { weights } = DESIGN_FONTS.find(font => font.family === family);
  const folder = folderOf(family);
  return weights
    .map(weight =>
      RULES[`${folder}${weight}.css`]
        .replace(/url\(\.\/(files\/[^)]+)\)/g, (_, file: string) => {
          const url = FILES[folder + file];
          if (!url) throw new Error(`No font file ${file}`);
          return `url("${new URL(url, window.location.href).href}")`;
        })
        .replace(/font-display:\s*swap/g, 'font-display: block'),
    )
    .join('\n');
}
