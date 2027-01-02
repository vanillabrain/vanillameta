import { HttpException, HttpStatus } from '@nestjs/common';
import { SQL_WORD_PART, isSqlWord } from './column-name.util';

const READONLY_START = /^\s*(select|with|show|explain|describe|desc)\b/i;
const KEYWORDS =
  '(?:insert|update|delete|drop|alter|truncate|create|replace|merge|grant|revoke|call|exec|execute|vacuum|attach|detach|into|lock|unlock|deny|dbcc|reconfigure|shutdown|kill|writetext|updatetext)';
const WRITE_KEYWORD = new RegExp(`^${KEYWORDS}$`, 'iu');
// SQL Server ends 0x1F and 1e where the next letter cannot belong to them, and reads a keyword from there.
const AFTER_NUMBER = new RegExp(
  `(?<!${SQL_WORD_PART})(?:0x(?![0-9a-f]+(?!${SQL_WORD_PART}))[0-9a-f]*|[0-9][0-9_]*(?:[.][0-9_]*)?e[0-9_]*)(?:${KEYWORDS}|backup|restore)(?!${SQL_WORD_PART})`,
  'iu',
);
const WORDS = new RegExp(`${SQL_WORD_PART}+`, 'gu');
// A word starts with a letter or _, so a keyword can follow a number without a space.
const NUMBER = /^[\p{M}\p{Nd}][\p{M}\p{Nd}_]*(?:e[\p{Nd}_]+)?/iu;
/** A keyword inside a Korean word, such as the column call수, is not one for the engine either. */
function writes(sql: string) {
  if (AFTER_NUMBER.test(sql)) return true;
  const words = (sql.match(WORDS) ?? []).map(word => word.replace(NUMBER, ''));
  return (
    words.some(word => WRITE_KEYWORD.test(word)) ||
    // A column can be called backup. Only with one of these words is it a statement of SQL Server.
    (words.some(word => /^(backup|restore)$/i.test(word)) &&
      words.some(word =>
        /^(database|log|tran|transaction|certificate|master|symmetric)$/i.test(word),
      ))
  );
}
/** Without the semicolons and spaces at its end. A regular expression is slow on many of them. */
function withoutEnd(sql: string) {
  let end = sql.length;
  while (end && /[;\s]/.test(sql[end - 1])) end--;
  return sql.slice(0, end);
}

/**
 * 사용자 쿼리가 읽기 전용인지 검증
 * - SELECT/WITH/SHOW/EXPLAIN/DESCRIBE로 시작해야 함
 * - 멀티 스테이트먼트(;) 차단
 * - 쓰기 키워드 포함 시 차단
 * QUERY_ALLOW_WRITE=true 설정 시 비활성화
 */
export function assertReadOnlyQuery(query: string) {
  if (process.env.QUERY_ALLOW_WRITE === 'true') return;
  const cleaned = withoutEnd(String(query || ''));
  if (
    cleaned.length === 0 ||
    cleaned.includes(';') ||
    !READONLY_START.test(cleaned) ||
    writes(cleaned)
  ) {
    throw new HttpException('only read-only queries are allowed', HttpStatus.BAD_REQUEST);
  }
}

/**
 * SQL 식별자(테이블/스키마명) 검증 - 인젝션 방지용 화이트리스트
 */
export function assertSafeIdentifier(name: string) {
  if (!/^[A-Za-z0-9_$.-]+$/.test(String(name || ''))) {
    throw new HttpException('invalid table name', HttpStatus.BAD_REQUEST);
  }
}

/** A column that goes into SQL without quotes. An uploaded file can have Korean ones. */
export function assertSafeColumn(name: string) {
  if (
    !String(name || '')
      .split('.')
      .every(isSqlWord)
  )
    assertSafeIdentifier(name);
}
