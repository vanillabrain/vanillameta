import { z } from 'zod';
import { del, get, post, put } from '@/helpers/apiHelper';
import { AI_ARTIFACT_KINDS, isUnknownKind, UnknownKindError } from './aiArtifactKinds';
import { anonymous } from './fileArtifactService';
import { keptProposalSchema } from './metricProposal';
import { postNdjson } from './ndjsonClient';
import { AttachedImage, sentImage } from '@/pages/AiArtifacts/files/attachedImage';

const summarySchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(AI_ARTIFACT_KINDS),
  title: z.string().max(200),
  revision: z.number().int().positive(),
  updatedAt: z.string(),
});
const permissionSchema = z.enum(['view', 'edit']);
const receivedSchema = summarySchema.extend({ ownerName: z.string() });
/** Who saved a revision when the owner did not: `name` is null for someone who has left. */
const writerSchema = z.object({ name: z.string().nullable() }).nullable();
/** The pictures that the content names, by id. Only data: addresses of pictures, so showing one asks no server. */
const imagesSchema = z.record(z.string().regex(/^data:image\/(png|jpeg|webp);base64,/)).default({});
const detailSchema = summarySchema.extend({
  createdAt: z.string().optional(),
  content: z.record(z.unknown()),
  images: imagesSchema,
  ownership: z.enum(['owned', 'received']),
  ownerName: z.string(),
  writer: writerSchema,
  canEdit: z.boolean(),
  canShare: z.boolean(),
  canDelete: z.boolean(),
  /** Defaults, here and below: a server from before copying does not send them. */
  canCopy: z.boolean().default(false),
  /** For a copy: the original it was made from. `ownerName` is null for someone who has left. */
  copiedFrom: z.object({ title: z.string(), ownerName: z.string().nullable() }).nullable().default(null),
  /** What people with the public link see; null without an open link, and for anyone but the owner. */
  publishedRevision: z.number().int().positive().nullable(),
  /** For the owner: this revision of the page failed on the screen of someone it is shared with. */
  failedForOthers: z.boolean().default(false),
});
const versionSummarySchema = z.object({
  revision: z.number().int().positive(),
  title: z.string().max(200),
  savedAt: z.string(),
});
const versionItemSchema = versionSummarySchema.extend({ writer: writerSchema });
const versionSchema = versionSummarySchema.extend({
  kind: summarySchema.shape.kind,
  content: z.record(z.unknown()),
  images: imagesSchema,
});
const accountId = z.number().int().positive();
const boardNameSchema = z.object({ id: z.string(), name: z.string() });
/** One of this person's requests to the AI. `revision`: what it saved; null when the AI only answered. */
const turnSchema = z.object({
  id: z.number().int().positive(),
  instruction: z.string(),
  reply: z.string().nullable(),
  ai: z.string().nullable(),
  revision: z.number().int().positive().nullable(),
  undone: z.boolean(),
  /** The names of the files sent along. */
  files: z.array(z.string()).nullable(),
  /** The start of the part of the artifact that the request was about. */
  selected: z.string().nullable(),
  /** The metric the AI proposed because it was missing. */
  metric: keptProposalSchema.nullish(),
  /** Of a design with several boards: what became of them, and the one that was looked at (`at`). */
  boards: z
    .object({
      at: boardNameSchema,
      changed: z.array(boardNameSchema),
      added: z.array(boardNameSchema),
      removed: z.array(boardNameSchema),
      kept: z.number().int().nonnegative(),
      reordered: z.boolean(),
    })
    .nullish(),
});
const conversationSchema = z.object({
  items: z.array(turnSchema),
  /** The data that the artifact reads its numbers from. */
  metricSource: z.number().int().positive().nullable(),
});
/** The AI may have made a kind that this page does not know. It is saved, and opening it says so. */
const answeredSchema = summarySchema.extend({ kind: z.string(), turn: turnSchema });
const statusSchema = z.enum(['active', 'suspended']);
/** Data behind the metric numbers that a recipient has no right to read. */
const ownDataSchema = z.object({
  mine: z.literal(true),
  sourceId: z.number().int().positive(),
  name: z.string(),
  /** Of the right that the recipient holds now; goes back when it is given. */
  version: z.number().int().nonnegative(),
});
const missingDataSchema = z.discriminatedUnion('mine', [
  ownDataSchema,
  z.object({
    mine: z.literal(false),
    sourceId: z.number().int().positive(),
    name: z.string(),
    ownerName: z.string(),
  }),
]);
const shareSchema = z.object({
  recipientId: accountId,
  userId: z.string(),
  team: z.string(),
  permission: permissionSchema,
  status: statusSchema,
  metrics: z.enum(['all', 'partly', 'none', 'unchecked']).optional(),
  missing: z.array(missingDataSchema).default([]),
  /** The sharer's own data to choose from, where the server cannot tell which data is read. */
  choices: z.array(ownDataSchema).default([]),
  /** A metric that is read was deleted. */
  deleted: z.boolean().default(false),
});
const peerSchema = z.object({ id: accountId, userId: z.string(), team: z.string() });
const adminShareSchema = z.object({
  artifactId: z.string().uuid(),
  title: z.string(),
  ownerName: z.string(),
  recipientId: accountId,
  recipientName: z.string(),
  createdAt: z.string(),
  status: statusSchema,
});
const linkStatusSchema = z.enum(['active', 'expired', 'suspended']);
const linkSchema = z.object({
  status: linkStatusSchema,
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  revision: z.number().int().positive(),
});
const adminLinkSchema = z.object({
  artifactId: z.string().uuid(),
  title: z.string(),
  ownerName: z.string(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  status: linkStatusSchema,
});
const createdLinkSchema = z.object({ token: z.string().min(1).max(256), expiresAt: z.string().nullable() });
const publicArtifactSchema = z.object({
  kind: summarySchema.shape.kind,
  title: z.string().max(200),
  content: z.record(z.unknown()),
  images: imagesSchema,
});

/** One number of a company metric as it was reported for a week. Text where a number would lose digits. */
const weekReportSchema = z.object({
  metricId: z.number().int().positive(),
  dateColumn: z.string(),
  /** What people call that column. */
  dateColumnLabel: z.string().optional(),
  week: z.string(),
  label: z.string(),
  unit: z.string().nullable(),
  decimalPlaces: z.number(),
  value: z.union([z.number(), z.string()]).nullable(),
  inProgress: z.boolean(),
  reportedAt: z.string(),
  /** Null for someone who has left. */
  reportedBy: z.string().nullable(),
  timeZone: z.string(),
  calculationChanged: z.boolean(),
  /** The number stays, and cannot be read or reported again. */
  metricDeleted: z.boolean().default(false),
});
const weekReportsSchema = z.object({
  /** A week is its Monday, as YYYY-MM-DD in the time zone of the company. */
  currentWeek: z.string(),
  timeZone: z.string(),
  timeZoneSet: z.boolean(),
  canReport: z.boolean(),
  reports: z.array(weekReportSchema),
  /** How many this person may not see. */
  hidden: z.number(),
});

export type AiArtifactWeekReport = z.infer<typeof weekReportSchema>;
export type AiArtifactWeekReports = z.infer<typeof weekReportsSchema>;
export type AiArtifactSummary = z.infer<typeof summarySchema> & { ownerName?: string };
export type AiArtifactTurn = z.infer<typeof turnSchema>;
export type AiArtifactConversation = z.infer<typeof conversationSchema>;
export type AiArtifactAnswered = z.infer<typeof answeredSchema>;
export type AiArtifactDetail = z.infer<typeof detailSchema>;
export type AiArtifactKind = AiArtifactSummary['kind'];
export type AiArtifactVersion = z.infer<typeof versionSchema>;
export type AiArtifactMissingData = z.infer<typeof missingDataSchema>;
export type AiArtifactOwnData = z.infer<typeof ownDataSchema>;
export type AiArtifactShare = z.infer<typeof shareSchema>;
export type AiArtifactPermission = z.infer<typeof permissionSchema>;
export type AiArtifactWriter = z.infer<typeof writerSchema>;
export type AiArtifactPeer = z.infer<typeof peerSchema>;
export type AiArtifactAdminShare = z.infer<typeof adminShareSchema>;
export type AiArtifactLink = z.infer<typeof linkSchema>;
export type AiArtifactAdminLink = z.infer<typeof adminLinkSchema>;
export type AiArtifactPublic = z.infer<typeof publicArtifactSchema>;

const root = '/ai-artifacts';
const artifactPath = (id: string) => `${root}/${z.string().uuid().parse(id)}`;
/** A colleague who may edit reads and restores under `shared`, where the server shows less. */
const versionsPath = (id: string, owned: boolean) =>
  `${root}/${owned ? '' : 'shared/'}${z.string().uuid().parse(id)}/versions`;
// A write is not replayed after a token refresh; the screen reads again instead.
const once = { _retry: true };
// An expired sign-in is refused before the model is asked, so these two may be sent again after a refresh.
// The server allows a model call up to 180 s; the default client timeout is 10 s.
const AI_TIMEOUT_MS = 190_000;
// Pictures take longer than text on a slow line, and a metric is computed on the whole table.
const SLOW = { timeout: 60_000 };

/** An answer the AI is still writing: what it makes, and the text so far. */
export type AiArtifactDraft = {
  kind: AiArtifactKind;
  title: string;
  text: string;
  /** The pictures sent with the request, which the text may already name. */
  images?: Record<string, string>;
};
type OnDraft = (draft: AiArtifactDraft) => void;
/** `files`: what the browser read out of them; the files themselves are not sent. */
type AskOptions = {
  modelId?: string;
  files?: { name: string; text: string }[];
  images?: AttachedImage[];
  /** A source of company data; the names of its metrics and columns go to the AI. */
  metricSource?: number;
  onDraft?: OnDraft;
};
/** `selected`: the part of the artifact the person marked, with the words around it. `board`: the one of a design that is looked at. */
type EditOptions = AskOptions & { selected?: { text: string; before: string; after: string }; board?: string };

/** What someone saved through an html artifact. `by` is null when the account is gone. */
const entrySchema = z.object({
  key: z.string(),
  value: z.unknown(),
  by: z.string().nullable(),
  mine: z.boolean(),
  at: z.string(),
});
type EntryPlace = { list: unknown; key: unknown };

/** `unknown`: how many are left out, because their kind is newer than this page. */
export type AiArtifactList = { items: AiArtifactSummary[]; unknown: number };
async function listOf(path: string, schema: typeof summarySchema, signal?: AbortSignal): Promise<AiArtifactList> {
  const { items } = z
    .object({ items: z.array(z.object({ kind: z.string() }).passthrough()) })
    .parse((await get(path, undefined, { signal })).data);
  const known = items.filter(({ kind }) => !isUnknownKind(kind));
  return { items: z.array(schema).parse(known), unknown: items.length - known.length };
}

function opened<T extends z.ZodTypeAny>(schema: T, data: any): z.infer<T> {
  if (isUnknownKind(data?.kind)) throw new UnknownKindError();
  return schema.parse(data);
}

const draftSchema = z.object({ kind: summarySchema.shape.kind, title: z.string() });

/** The whole wait is allowed to be silent: a proxy that holds the stream back only takes the preview away. */
async function askAi(
  path: string,
  { images, ...body }: { images?: AttachedImage[]; [key: string]: unknown },
  signal?: AbortSignal,
  onDraft?: OnDraft,
): Promise<AiArtifactAnswered> {
  const sent = Object.fromEntries((images ?? []).map(({ id, url }) => [id, url]));
  let draft: AiArtifactDraft | undefined;
  const saved = await postNdjson(
    path,
    { ...body, images: images?.map(sentImage) },
    {
      signal,
      idleMs: AI_TIMEOUT_MS,
      onEvent: event => {
        if (event.type === 'draft') {
          const head = draftSchema.safeParse(event);
          draft = head.success ? { kind: head.data.kind, title: head.data.title, text: '', images: sent } : undefined;
        } else if (event.type === 'text' && draft) draft = { ...draft, text: draft.text + event.text };
        else return;
        if (draft) onDraft?.(draft);
      },
    },
  );
  return answeredSchema.parse(saved);
}

export const aiArtifactService = {
  list: (signal?: AbortSignal) => listOf(root, summarySchema, signal),
  shared: (signal?: AbortSignal) => listOf(`${root}/shared`, receivedSchema, signal),
  async detail(id: string, signal?: AbortSignal): Promise<AiArtifactDetail> {
    const detail = opened(detailSchema, (await get(artifactPath(id), undefined, { signal })).data);
    if (detail.id !== id) throw new Error('Artifact mismatch');
    return detail;
  },
  // Unlike the writes below, these two are sent again after a token refresh: the refused request wrote nothing,
  // and someone may have been typing for longer than a token lasts.
  async create(
    kind: AiArtifactKind,
    title: string,
    content: Record<string, unknown>,
    images: AttachedImage[] = [],
  ): Promise<AiArtifactSummary> {
    const body = { kind, title, content, images: images.map(sentImage) };
    return summarySchema.parse((await post(root, body, images.length ? SLOW : undefined)).data);
  },
  /** The model picks the kind and the title. Nothing is saved unless the answer is a valid artifact. */
  async createByAi(
    instruction: string,
    signal?: AbortSignal,
    { onDraft, ...options }: AskOptions = {},
  ): Promise<AiArtifactAnswered> {
    return askAi(`${root}/ai`, { instruction, ...options }, signal, onDraft);
  },
  /** One new revision of the artifact, or only an answer: then the revision stays. The server knows what was said before. Refused with 409 when the artifact moved past `expectedRevision`. */
  async editByAi(
    id: string,
    expectedRevision: number,
    instruction: string,
    signal?: AbortSignal,
    { onDraft, ...options }: EditOptions = {},
  ): Promise<AiArtifactAnswered> {
    return askAi(`${artifactPath(id)}/ai`, { instruction, expectedRevision, ...options }, signal, onDraft);
  },
  /** This person's own conversation with the AI about the artifact, oldest first. */
  async turns(id: string, signal?: AbortSignal): Promise<AiArtifactConversation> {
    const response = await get(`${artifactPath(id)}/ai`, undefined, { signal });
    return conversationSchema.parse(response.data);
  },
  /** Takes back what one request changed. Refused with 409 when the artifact moved past it. */
  async undoTurn(id: string, turnId: number, expectedRevision: number): Promise<void> {
    await post(`${artifactPath(id)}/ai/${turnSchema.shape.id.parse(turnId)}/undo`, { expectedRevision }, once);
  },
  /**
   * Refused with 409 when the artifact moved past `expectedRevision`. `continues`: this goes on with this person's
   * own last save, which then is no version of its own. Gives back the new revision.
   */
  async update(
    id: string,
    expectedRevision: number,
    title: string,
    content: Record<string, unknown>,
    images: AttachedImage[] = [],
    continues = false,
  ): Promise<number> {
    const body = { expectedRevision, title, content, images: images.map(sentImage), ...(continues && { continues }) };
    return summarySchema.parse((await put(artifactPath(id), body, images.length ? SLOW : undefined)).data).revision;
  },
  // The page inside the artifact chooses the names, so the server checks them and they stay out of the address.
  async entries(id: string, list: unknown) {
    return z.array(entrySchema).parse((await post(`${artifactPath(id)}/entries/read`, { list })).data);
  },
  /** Writes this person's own entry. Sending it twice leaves one. */
  async saveEntry(id: string, entry: EntryPlace & { value: unknown }): Promise<void> {
    await put(`${artifactPath(id)}/entries`, entry);
  },
  async removeEntry(id: string, place: EntryPlace): Promise<void> {
    await post(`${artifactPath(id)}/entries/remove`, place);
  },
  /** For the owner: the entries of everyone. */
  async clearEntries(id: string): Promise<void> {
    await del(`${artifactPath(id)}/entries`);
  },
  async weekReports(id: string, signal?: AbortSignal): Promise<AiArtifactWeekReports> {
    return weekReportsSchema.parse((await get(`${artifactPath(id)}/week-reports`, undefined, { signal })).data);
  },
  /** The server computes the number. `newer`: someone reported the same week later, and that one stays. */
  async reportWeek(id: string, week: string, metric: { metricId: number; dateColumn: string }) {
    const response = await put(`${artifactPath(id)}/week-reports/${week}`, metric, SLOW);
    return z.object({ report: weekReportSchema, kept: z.enum(['this', 'newer']) }).parse(response.data);
  },
  async versions(id: string, owned: boolean, signal?: AbortSignal) {
    const response = await get(versionsPath(id, owned), undefined, { signal });
    return z.object({ items: z.array(versionItemSchema), limit: z.number().int().positive() }).parse(response.data);
  },
  async version(id: string, revision: number, owned: boolean, signal?: AbortSignal): Promise<AiArtifactVersion> {
    const path = `${versionsPath(id, owned)}/${z.number().int().positive().parse(revision)}`;
    const found = versionSchema.parse((await get(path, undefined, { signal })).data);
    if (found.revision !== revision) throw new Error('Version mismatch');
    return found;
  },
  /** Makes an earlier revision the newest one, unless the artifact moved past `expectedRevision`. */
  async restore(id: string, revision: number, expectedRevision: number, owned: boolean): Promise<void> {
    const path = `${versionsPath(id, owned)}/${z.number().int().positive().parse(revision)}/restore`;
    await post(path, { expectedRevision }, once);
  },
  /** A copy that belongs to this person. Not sent twice: each request makes another one. */
  async copy(id: string): Promise<AiArtifactSummary> {
    return summarySchema.parse((await post(`${artifactPath(id)}/copy`, {}, once)).data);
  },
  /** This revision of a colleague's page failed on this screen. */
  async reportFailure(id: string, revision: number): Promise<void> {
    await post(`${artifactPath(id)}/failed`, { revision }, once);
  },
  /** Whether people who may only view it can copy it. */
  async setCopyable(id: string, copyable: boolean): Promise<void> {
    await put(`${artifactPath(id)}/copyable`, { copyable }, once);
  },
  async shares(id: string, signal?: AbortSignal) {
    const response = await get(`${artifactPath(id)}/shares`, undefined, { signal });
    return z
      .object({
        copyable: z.boolean().default(true),
        readsMetrics: z.boolean().default(false),
        items: z.array(shareSchema),
        link: linkSchema.nullable(),
      })
      .parse(response.data);
  },
  /** `expectedRevision`: what the owner is looking at; 409 when somebody saved another one meanwhile. */
  async createLink(id: string, expiresAt: string | null, expectedRevision: number) {
    const response = await post(`${artifactPath(id)}/link`, { expiresAt, expectedRevision }, once);
    return createdLinkSchema.parse(response.data);
  },
  /** Shows this revision on the link that is already out. */
  async publishLink(id: string, expectedRevision: number): Promise<void> {
    await post(`${artifactPath(id)}/link/publish`, { expectedRevision }, once);
  },
  async revokeLink(id: string): Promise<void> {
    await del(`${artifactPath(id)}/link`, once);
  },
  async adminLinks(offset: number) {
    const response = await get(`${root}/admin/links`, { offset });
    return z.object({ items: z.array(adminLinkSchema), nextOffset: z.number().int().nullable() }).parse(response.data);
  },
  async publicArtifact(token: string, signal?: AbortSignal): Promise<AiArtifactPublic> {
    const response = await anonymous.get('/ai-artifact-link', {
      headers: { 'X-Artifact-Link-Token': z.string().min(1).max(256).parse(token) },
      signal,
    });
    return opened(publicArtifactSchema, response.data);
  },
  async peers(id: string, q: string, afterId: number) {
    const response = await get(`${artifactPath(id)}/peers`, { q, afterId });
    return z.object({ items: z.array(peerSchema), nextCursor: accountId.nullable() }).parse(response.data);
  },
  async share(id: string, recipientId: number, permission: AiArtifactPermission): Promise<void> {
    await post(`${artifactPath(id)}/shares`, { recipientId: accountId.parse(recipientId), permission }, once);
  },
  /** Changes an open share only. Refused with 409 when it was closed meanwhile, so nobody is shared with again. */
  async changePermission(id: string, recipientId: number, permission: AiArtifactPermission): Promise<void> {
    const body = { recipientId: accountId.parse(recipientId), permission, onlyIfOpen: true };
    await post(`${artifactPath(id)}/shares`, body, once);
  },
  async revoke(id: string, recipientId: number): Promise<void> {
    await del(`${artifactPath(id)}/shares/${accountId.parse(recipientId)}`, once);
  },
  async remove(id: string, revision: number): Promise<void> {
    await del(`${artifactPath(id)}?revision=${z.number().int().positive().parse(revision)}`, once);
  },
  async adminShares(offset: number) {
    const response = await get(`${root}/admin/shares`, { offset });
    return z.object({ items: z.array(adminShareSchema), nextOffset: z.number().int().nullable() }).parse(response.data);
  },
};
