import { asData } from './ai-artifact-files';
import { EntityManager, LessThanOrEqual } from 'typeorm';
import { AiArtifactTurn } from './ai-artifact-turn.entity';

/** How many turns each person keeps per artifact; older ones are dropped. */
export const MAX_TURNS = 100;
/** How many of the latest turns go to the model with a new request, and how much text of them. */
const TURNS_TO_MODEL = 10;
const TEXT_TO_MODEL = 12_000;

export type AiArtifactTurnView = Omit<AiArtifactTurn, 'artifactId' | 'userId'>;
type Whose = { artifactId: string; userId: number };

const view = (turn: AiArtifactTurn): AiArtifactTurnView => ({
  id: turn.id,
  instruction: turn.instruction,
  reply: turn.reply,
  ai: turn.ai,
  revision: turn.revision,
  undone: turn.undone,
  createdAt: turn.createdAt,
  files: turn.files,
  selected: turn.selected,
  metric: turn.metric,
  boards: turn.boards,
});

/** This person's own turns about the artifact, oldest first. */
export async function ownTurns(
  manager: EntityManager,
  { artifactId, userId }: Whose,
  take = MAX_TURNS,
): Promise<AiArtifactTurnView[]> {
  const rows = await manager.find(AiArtifactTurn, {
    where: { artifactId, userId },
    order: { id: 'DESC' },
    take,
  });
  return rows.reverse().map(view);
}

export async function addTurn(
  manager: EntityManager,
  { artifactId, userId }: Whose,
  turn: Pick<
    AiArtifactTurn,
    'instruction' | 'reply' | 'ai' | 'revision' | 'files' | 'selected' | 'metric' | 'boards'
  >,
): Promise<AiArtifactTurnView> {
  const saved = await manager.save(AiArtifactTurn, {
    ...turn,
    artifactId,
    userId,
    undone: false,
    createdAt: new Date().toISOString(),
  });
  const [tooOld] = await manager.find(AiArtifactTurn, {
    select: { id: true },
    where: { artifactId, userId },
    order: { id: 'DESC' },
    skip: MAX_TURNS,
    take: 1,
  });
  if (tooOld)
    await manager.delete(AiArtifactTurn, { artifactId, userId, id: LessThanOrEqual(tooOld.id) });
  return view(saved);
}

function outcomeOf({ revision, undone }: AiArtifactTurnView): string {
  if (revision === null) return 'nothing was changed';
  return undone
    ? 'changed, then taken back by the person'
    : `changed, saved as version ${revision}`;
}

/** The latest turns as the model reads them, oldest first; the oldest are left out when they are too long. */
export async function conversationFor(manager: EntityManager, whose: Whose): Promise<string[]> {
  const turns = await ownTurns(manager, whose, TURNS_TO_MODEL);
  const lines: string[] = [];
  let left = TEXT_TO_MODEL;
  for (const turn of turns.reverse()) {
    const text = [
      `person: ${turn.instruction}`,
      ...(turn.selected ? [`[about this part: ${asData(JSON.stringify(turn.selected))}]`] : []),
      ...(turn.boards ? [`[looking at board ${asData(JSON.stringify(turn.boards.at))}]`] : []),
      ...(turn.files ? [`[sent with files: ${asData(turn.files.join(', '))}]`] : []),
      `you: ${asData(turn.reply ?? '')} [${outcomeOf(turn)}]`,
    ].join('\n');
    left -= text.length;
    if (left < 0) break;
    lines.unshift(text);
  }
  return lines;
}
