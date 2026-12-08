import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/** A row means the artifact is shared with the recipient; revoking deletes the row. */
@Entity('ai_artifact_share')
@Index('IDX_ai_artifact_share_recipient', ['recipientId'])
export class AiArtifactShare {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  @PrimaryColumn({ type: 'integer' }) recipientId: number;
  /** The accounts' authVersion at sharing time: deactivation, transfer or departure suspends the share. */
  @Column({ type: 'integer' }) ownerAuthVersion: number;
  @Column({ type: 'integer' }) recipientAuthVersion: number;
  @Column({ type: 'varchar', length: 32 }) createdAt: string;
}
