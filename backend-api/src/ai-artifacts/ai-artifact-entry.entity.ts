import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * What a person saved through an html artifact, such as a vote. The author is part of the key, so no request
 * can name someone else's entry, and saving again writes the same row.
 */
@Entity('ai_artifact_entry')
export class AiArtifactEntry {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  @PrimaryColumn({ type: 'varchar', length: 60 }) list: string;
  @PrimaryColumn({ type: 'integer' }) authorId: number;
  /** Tells one person's entries in a list apart; empty for the only one. */
  @PrimaryColumn({ type: 'varchar', length: 60 }) entryKey: string;
  /** JSON text. */
  @Column({ type: 'text' }) value: string;
  @Column({ type: 'varchar', length: 32 }) createdAt: string;
  @Column({ type: 'varchar', length: 32 }) updatedAt: string;
}
