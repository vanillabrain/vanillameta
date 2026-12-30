import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

export type AiArtifactKind = 'html' | 'document' | 'sheet' | 'chart' | 'slides';

@Entity('ai_artifact')
@Index('IDX_ai_artifact_owner', ['ownerId', 'updatedAt'])
export class AiArtifact {
  @PrimaryColumn({ type: 'varchar', length: 36 }) id: string;
  @Column({ type: 'integer' }) ownerId: number;
  @Column({ type: 'integer', nullable: true }) organizationId: number | null;
  @Column({ type: 'varchar', length: 16 }) kind: AiArtifactKind;
  @Column({ type: 'varchar', length: 200 }) title: string;
  @Column({ type: 'simple-json' }) content: Record<string, unknown>;
  @Column({ type: 'integer' }) revision: number;
  /** Who wrote the current revision. No foreign key: a departed person is shown as such, not cleared. */
  @Column({ type: 'integer', nullable: true }) updatedBy: number | null;
  /**
   * False: people who may only view it get no copy. Whoever can read it can still write it down again, so
   * this is the owner's wish and no protection of the content.
   */
  @Column({ type: 'boolean', default: true }) copyable: boolean;
  /** For a copy: the title of the original and its owner at that time. No foreign key, like `updatedBy`. */
  @Column({ type: 'varchar', length: 200, nullable: true }) sourceTitle: string | null;
  @Column({ type: 'integer', nullable: true }) sourceOwnerId: number | null;
  /**
   * The latest revision of a web page that failed on the screen of someone it is shared with. Neither who
   * that was nor the error is kept: the owner decided so, and the number is enough for an AI to repair it.
   */
  @Column({ type: 'integer', nullable: true }) failedRevision: number | null;
  @Column({ type: 'varchar', length: 32 }) createdAt: string;
  @Column({ type: 'varchar', length: 32 }) updatedAt: string;
  @Column({ type: 'varchar', length: 32, nullable: true }) deletedAt: string | null;
}
