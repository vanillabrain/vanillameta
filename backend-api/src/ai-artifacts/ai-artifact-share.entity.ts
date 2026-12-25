import { Check, Column, Entity, Index, PrimaryColumn } from 'typeorm';

/** What a recipient may do: read only, or also change the artifact while the share is open. */
export type AiArtifactSharePermission = 'view' | 'edit';

/** A row means the artifact is shared with the recipient; revoking deletes the row. */
@Entity('ai_artifact_share')
@Index('IDX_ai_artifact_share_recipient', ['recipientId'])
@Check('CHK_ai_artifact_share_permission', "permission IN ('view', 'edit')")
export class AiArtifactShare {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  @PrimaryColumn({ type: 'integer' }) recipientId: number;
  /** The accounts' authVersion at sharing time: deactivation, transfer or departure suspends the share. */
  @Column({ type: 'integer' }) ownerAuthVersion: number;
  @Column({ type: 'integer' }) recipientAuthVersion: number;
  @Column({ type: 'varchar', length: 32 }) createdAt: string;
  @Column({ type: 'varchar', length: 8, default: 'view' }) permission: AiArtifactSharePermission;
}
