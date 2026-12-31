import { EntityManager } from 'typeorm';
import { businessDate } from '../ai/dashboard-date-range';
import { COMPANY_SETTINGS_ID, CompanySettings } from './entities/company-settings.entity';
import { EnterpriseOrganization } from './entities/enterprise-organization.entity';
import { isManagedMode } from './organization-mode';

/** The zone the weekly status counts days and weeks in. `set` is false when UTC only stands in. */
export async function companyTimeZone(
  manager: EntityManager,
): Promise<{ timeZone: string; set: boolean }> {
  const saved = await manager.findOneBy(CompanySettings, { id: COMPANY_SETTINGS_ID });
  return { timeZone: saved?.timeZone ?? 'UTC', set: Boolean(saved?.timeZone) };
}

/** Only here can an admin change the company settings. */
export async function managesOneOrganization(manager: EntityManager): Promise<boolean> {
  return isManagedMode() && (await manager.count(EnterpriseOrganization)) === 1;
}

/** Whether external AIs may read reported numbers now. Never where no admin could turn it off. */
export async function externalAiMayReadReportedNumbers(manager: EntityManager): Promise<boolean> {
  if (!(await managesOneOrganization(manager))) return false;
  const saved = await manager.findOneBy(CompanySettings, { id: COMPANY_SETTINGS_ID });
  return saved?.mcpReportedNumbers === true;
}

/** The Monday, as YYYY-MM-DD, of the week the instant falls in where the zone's clocks are. */
export function weekOf(instant: Date, timeZone: string): string {
  const monday = new Date(`${businessDate(instant, timeZone)}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}
