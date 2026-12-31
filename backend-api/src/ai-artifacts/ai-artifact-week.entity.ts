import { Entity, EntityManager, PrimaryColumn } from 'typeorm';

/**
 * made_app: made on the screen. made_mcp: made through someone's own AI. shared: given to a teammate.
 * linked: published on a link. opened: read by someone it was shared with, or by their AI.
 * Reporting the numbers of a week in an artifact that is shared or linked counts as shared or linked again.
 */
export type ArtifactEvent = 'made_app' | 'made_mcp' | 'shared' | 'linked' | 'opened';

/**
 * That something happened to an artifact in a week, for the totals of docs/goals.md. It outlives a revoked
 * share and a deleted artifact, whose own rows are gone. It does not name who did it or how often, and no
 * screen shows it.
 */
@Entity('ai_artifact_week')
export class AiArtifactWeek {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  /** The Monday the week starts on, in UTC, as YYYY-MM-DD. */
  @PrimaryColumn({ type: 'varchar', length: 10 }) week: string;
  @PrimaryColumn({ type: 'varchar', length: 8 }) event: ArtifactEvent;
}

export function weekOf(now: Date): string {
  const monday = new Date(now);
  monday.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

/** The first time in the week writes the row; later ones change nothing. */
export async function recordArtifactEvent(
  manager: EntityManager,
  artifactId: string,
  event: ArtifactEvent,
  now = new Date(),
): Promise<void> {
  await manager
    .createQueryBuilder()
    .insert()
    .into(AiArtifactWeek)
    .values({ artifactId, week: weekOf(now), event })
    .orIgnore()
    .updateEntity(false)
    .execute();
}
