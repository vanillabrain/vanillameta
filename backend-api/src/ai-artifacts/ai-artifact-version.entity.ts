import { Column, Entity, PrimaryColumn } from 'typeorm';

/** A revision that an update replaced. The current one lives only in `ai_artifact`. */
@Entity('ai_artifact_version')
export class AiArtifactVersion {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  @PrimaryColumn({ type: 'integer' }) revision: number;
  @Column({ type: 'varchar', length: 200 }) title: string;
  @Column({ type: 'simple-json' }) content: Record<string, unknown>;
  /** When this revision was saved, not when it was replaced. */
  @Column({ type: 'varchar', length: 32 }) savedAt: string;
  /** Who saved this revision; copied from the artifact's updatedBy when it is replaced. */
  @Column({ type: 'integer', nullable: true }) savedBy: number | null;
}
