import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * An image that a revision of an artifact shows. The content names it as `vm-image:<id>`. The id is made
 * from the bytes, so the same picture is one row and an id never changes what it stands for.
 */
@Entity('ai_artifact_image')
export class AiArtifactImage {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  @PrimaryColumn({ type: 'varchar', length: 16 }) id: string;
  @Column({ type: 'varchar', length: 20 }) mediaType: string;
  /** Base64. */
  @Column({ type: 'text' }) data: string;
  @Column({ type: 'varchar', length: 32 }) createdAt: string;
}
