import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { MetricProposal } from '../bi/metric-proposal';
import type { BoardChanges, BoardName } from './design/design-boards';

/**
 * One request to the AI about an artifact and what came of it. Only the person who wrote it reads it: the
 * owner does not see what a recipient asked, nor the other way round.
 */
@Entity('ai_artifact_turn')
@Index('IDX_ai_artifact_turn_person', ['artifactId', 'userId'])
export class AiArtifactTurn {
  @PrimaryGeneratedColumn() id: number;
  @Column({ type: 'varchar', length: 36 }) artifactId: string;
  @Column({ type: 'integer' }) userId: number;
  @Column({ type: 'text' }) instruction: string;
  /** What the AI said to the person; null when it only made the change. */
  @Column({ type: 'text', nullable: true }) reply: string | null;
  /** The AI that answered, by the name people picked it by. */
  @Column({ type: 'varchar', length: 200, nullable: true }) ai: string | null;
  /** The revision this request saved; null when the AI answered without a change. */
  @Column({ type: 'integer', nullable: true }) revision: number | null;
  /** The person took the change back. */
  @Column({ type: 'boolean', default: false }) undone: boolean;
  @Column({ type: 'varchar', length: 32 }) createdAt: string;
  /** The names of the files sent along; what was in them is not kept. */
  @Column({ type: 'simple-json', nullable: true }) files: string[] | null;
  /** The start of the part of the artifact that the request was about, when the person marked one. */
  @Column({ type: 'text', nullable: true }) selected: string | null;
  /** The metric the AI proposed because it was missing. A person makes it, or does not. */
  @Column({ type: 'simple-json', nullable: true }) metric: MetricProposal | null;
  /** What became of the boards of a design, and the one the person looked at. Null where there is only one. */
  @Column({ type: 'simple-json', nullable: true }) boards:
    | (BoardChanges & { at: BoardName })
    | null;
}
