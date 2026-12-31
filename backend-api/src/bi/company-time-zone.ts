import type { EntityManager } from 'typeorm';

/** The time zone that decides the days and weeks of the company. There is no setting for it yet. */
export async function companyTimeZone(_manager: EntityManager): Promise<string> {
  return 'UTC';
}
