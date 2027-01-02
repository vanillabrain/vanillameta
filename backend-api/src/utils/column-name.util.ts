/**
 * Besides ASCII, a column name can have the letters, marks and digits of any script: an SQL engine reads each of them
 * as a part of a word. Left out are the ones nobody sees, such as the Hangul filler, and the ones that look like a quote.
 */
const SEEN = String.raw`(?![\p{Default_Ignorable_Code_Point}\u02b0-\u02ff\u0374\u0559\u07f4\u07f5\ua78b\ua78c])`;
/** The source of a regular expression with the `u` flag: one character inside a word of SQL. */
export const SQL_WORD_PART = String.raw`(?:${SEEN}[\p{L}\p{M}\p{Nd}_])`;

/** The source of a regular expression with the `u` flag: one word of SQL, which can be a column without quotes. */
export const SQL_WORD = String.raw`(?:${SEEN}[\p{L}_])${SQL_WORD_PART}*`;
const WORD_ONLY = new RegExp(`^${SQL_WORD}$`, 'u');
const NOT_PART = new RegExp(`(?!${SQL_WORD_PART}).`, 'gsu');
const WORD_START = /^[\p{L}_]/u;

export const isSqlWord = (value: string) => WORD_ONLY.test(value);
export const startsSqlWord = (token: string) => WORD_START.test(token);
/** Texts, quoted names and words of SQL, and then whatever `rest` matches. */
export const sqlTokens = (rest: string) =>
  new RegExp(String.raw`'(?:''|[^'])*'|"(?:""|[^"])*"|${SQL_WORD}|${rest}`, 'gu');

/** The name in the data for a header of a file. It is empty when the header is. */
export function columnName(header: string) {
  const name = header.trim().normalize('NFC').replace(NOT_PART, '_');
  return name && !isSqlWord(name) ? `_${name}` : name;
}
