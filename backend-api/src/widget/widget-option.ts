import { BadRequestException } from '@nestjs/common';

/**
 * The option column holds the JSON text of one object. The editor sends the object and API clients
 * may send its JSON text, so both are reduced to that single encoding.
 */
export function widgetOptionJson(option: unknown): string {
  let value = option;
  if (typeof option === 'string') {
    try {
      value = JSON.parse(option);
    } catch {
      value = undefined;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException('위젯 속성(option)은 JSON 객체여야 합니다.');
  return JSON.stringify(value);
}
