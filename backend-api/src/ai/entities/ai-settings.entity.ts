import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * The one saved AI configuration of this server. `id` is always 1. The key is stored only as
 * `apiKeyEncrypted` (the connection-secret cipher); no column holds it in plain text.
 */
@Entity('ai_settings')
export class AiSettings {
  @PrimaryColumn({ type: 'integer' }) id: number;
  @Column({ type: 'varchar', length: 32 }) provider: string;
  @Column({ type: 'varchar', length: 200 }) model: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) baseUrl: string | null;
  @Column({ type: 'text', nullable: true }) apiKeyEncrypted: string | null;
  @Column({ type: 'integer' }) monthlyTokenLimit: number;
  @Column({ type: 'varchar', length: 255 }) updatedBy: string;
  @Column({ type: 'varchar', length: 32 }) updatedAt: string;
}
