import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * An AI people may pick besides the default in `ai_settings`. A row is added or removed, never changed, so
 * an id always means the provider, address and model that were on screen when a person picked it.
 */
@Entity('ai_model')
export class AiModel {
  @PrimaryColumn({ type: 'varchar', length: 36 }) id: string;
  @Column({ type: 'varchar', length: 80, unique: true }) name: string;
  @Column({ type: 'varchar', length: 32 }) provider: string;
  @Column({ type: 'varchar', length: 200 }) model: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) baseUrl: string | null;
  @Column({ type: 'text' }) apiKeyEncrypted: string;
  @Column({ type: 'varchar', length: 255 }) updatedBy: string;
  @Column({ type: 'varchar', length: 32 }) updatedAt: string;
}
