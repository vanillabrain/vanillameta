import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('ai_artifact_link')
@Index('UQ_ai_artifact_link_token', ['tokenHash'], { unique: true })
export class AiArtifactLink {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  @Column({ type: 'varchar', length: 64 }) tokenHash: string;
  @Column({ type: 'integer' }) ownerAuthVersion: number;
  @Column({ type: 'varchar', length: 32, nullable: true }) expiresAt: string | null;
  @Column({ type: 'varchar', length: 32 }) createdAt: string;
  /**
   * What the link shows. All three are null while the current revision is the published one; the first
   * save after publishing moves the published revision here. Only `publishedColumns` reads them.
   */
  @Column({ type: 'integer', nullable: true }) revision: number | null;
  @Column({ type: 'varchar', length: 200, nullable: true }) title: string | null;
  @Column({ type: 'simple-json', nullable: true }) content: Record<string, unknown> | null;
}
