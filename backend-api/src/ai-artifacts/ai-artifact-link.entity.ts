import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * A row means the artifact has a public link. Revoking, replacing and deleting the artifact remove
 * it; `openLinks` decides at each read whether it still opens. Only the token's SHA-256 is stored.
 */
@Entity('ai_artifact_link')
@Index('UQ_ai_artifact_link_token', ['tokenHash'], { unique: true })
export class AiArtifactLink {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  @Column({ type: 'varchar', length: 64 }) tokenHash: string;
  /** The owner's authVersion when the link was made: deactivation, transfer or departure stops it. */
  @Column({ type: 'integer' }) ownerAuthVersion: number;
  @Column({ type: 'varchar', length: 32, nullable: true }) expiresAt: string | null;
  @Column({ type: 'varchar', length: 32 }) createdAt: string;
}
