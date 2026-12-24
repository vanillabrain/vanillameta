import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('ai_artifact_link')
@Index('UQ_ai_artifact_link_token', ['tokenHash'], { unique: true })
export class AiArtifactLink {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  @Column({ type: 'varchar', length: 64 }) tokenHash: string;
  @Column({ type: 'integer' }) ownerAuthVersion: number;
  @Column({ type: 'varchar', length: 32, nullable: true }) expiresAt: string | null;
  @Column({ type: 'varchar', length: 32 }) createdAt: string;
}
