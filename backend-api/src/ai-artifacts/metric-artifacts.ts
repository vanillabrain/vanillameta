import { EntityManager } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { openShares } from './ai-artifact-access';
import { AI_ARTIFACT_KINDS, KIND_FACTS, MetricReading } from './ai-artifact-kinds';
import { metricsNamedBy } from './ai-artifact-metrics';
import { AiArtifact } from './ai-artifact.entity';

/** `open` are those the person may open, the newest first. The others are only counted. */
type Found = { count: number; open: { id: string; title: string }[] };
export type MetricArtifacts = {
  reading: Found;
  /** Their text does not show which metrics they read, so this can be one of them. */
  unclear: Found;
};

/** So many contents are in memory at a time. */
const BATCH = 50;

/** Only the texts in which the database can tell that some metric may be read. */
const MAY_READ: Record<MetricReading, string> = {
  script: `a.content LIKE '%vanillameta%'`,
  formula: `UPPER(a.content) LIKE '%METRIC%'`,
};

type Reads = ReturnType<typeof metricsNamedBy>;
/** What a revision reads never changes, and to parse thousands of pages takes seconds. The oldest entry goes first. */
const known = new Map<string, Reads>();
const MAX_KNOWN = 20_000;
const keyOf = ({ id, revision }: AiArtifact) => `${id} ${revision}`;

async function readsOf(manager: EntityManager, artifacts: AiArtifact[]) {
  const reads = new Map<string, Reads>();
  const unread = artifacts.filter(artifact => {
    const key = keyOf(artifact);
    if (known.has(key)) reads.set(artifact.id, known.get(key));
    return !known.has(key);
  });
  for (let from = 0; from < unread.length; from += BATCH) {
    const contents = await manager
      .createQueryBuilder(AiArtifact, 'a')
      .select(['a.id', 'a.revision', 'a.kind', 'a.content'])
      .whereInIds(unread.slice(from, from + BATCH).map(({ id }) => id))
      .getMany();
    // One that was saved in between counts as it is now.
    for (const artifact of contents) {
      const named = metricsNamedBy(artifact.kind, artifact.content);
      reads.set(artifact.id, named);
      known.set(keyOf(artifact), named);
      // Other requests take their turn in between.
      await new Promise(setImmediate);
    }
  }
  for (const key of known.keys()) {
    if (known.size <= MAX_KNOWN) break;
    known.delete(key);
  }
  return reads;
}

/**
 * The pages and sheets of the actor's organization that read a metric as they are now. `ids` stands for the answer in
 * a revision: it changes when another artifact starts or stops to read the metric.
 */
export async function metricArtifacts(
  manager: EntityManager,
  metricId: number,
  actorId: number,
): Promise<{ artifacts: MetricArtifacts; ids: string[][] }> {
  const colleagues = manager
    .createQueryBuilder(EnterpriseMembership, 'mine')
    .innerJoin(EnterpriseMembership, 'theirs', 'theirs.organizationId = mine.organizationId')
    .where('mine.userId = :actorId')
    .select('theirs.userId');
  // The database leaves out most artifacts, so that only those that may read some metric are parsed.
  const candidates = await manager
    .createQueryBuilder(AiArtifact, 'a')
    .where('a.deletedAt IS NULL')
    .andWhere(`(a.ownerId = :actorId OR a.ownerId IN (${colleagues.getQuery()}))`, { actorId })
    .andWhere(
      `(${AI_ARTIFACT_KINDS.filter(kind => KIND_FACTS[kind].readsMetrics)
        .map(kind => `(a.kind = '${kind}' AND ${MAY_READ[KIND_FACTS[kind].readsMetrics]})`)
        .join(' OR ')})`,
    )
    .select(['a.id', 'a.ownerId', 'a.title', 'a.revision'])
    .orderBy('a.updatedAt', 'DESC')
    .getMany();
  const shared = await openShares(manager)
    .andWhere('s.recipientId = :actorId', { actorId })
    .select('s.artifactId', 'id')
    .getRawMany<{ id: string }>();
  const received = new Set(shared.map(({ id }) => id));

  const reads = await readsOf(manager, candidates);
  const reading = candidates.filter(({ id }) => reads.get(id)?.ids.includes(metricId));
  const unclear = candidates.filter(
    ({ id }) => reads.get(id)?.unknown && !reads.get(id).ids.includes(metricId),
  );
  const found = (artifacts: AiArtifact[]): Found => ({
    count: artifacts.length,
    open: artifacts
      .filter(({ id, ownerId }) => ownerId === actorId || received.has(id))
      .map(({ id, title }) => ({ id, title })),
  });
  return {
    artifacts: { reading: found(reading), unclear: found(unclear) },
    ids: [reading, unclear].map(artifacts => artifacts.map(({ id }) => id).sort()),
  };
}
