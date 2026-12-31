import { Column, Entity, PrimaryColumn } from 'typeorm';

export const COMPANY_SETTINGS_ID = 1;

/** One row for the installation, written by the first save. */
@Entity('company_settings')
export class CompanySettings {
  @PrimaryColumn({ type: 'integer' }) id: number;
  /** An IANA name, or null until an admin sets one. */
  @Column({ type: 'varchar', length: 128, nullable: true }) timeZone: string | null;
  /** Whether the external AI (MCP) of a person who may see a reported number may read it. */
  @Column({ type: 'boolean', default: false }) mcpReportedNumbers: boolean;
  @Column({ type: 'integer', default: 1 }) version: number;
}
