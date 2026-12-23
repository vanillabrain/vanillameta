import { Column, Entity, PrimaryColumn } from 'typeorm';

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
