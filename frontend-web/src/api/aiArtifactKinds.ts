/**
 * The kinds of artifact that this app can show. What a screen does with each is a Record beside it, so the type check
 * names what a new kind lacks. aiArtifactKinds.test.ts compares the list with that of the server.
 */
export const AI_ARTIFACT_KINDS = ['html', 'document', 'sheet', 'chart', 'slides'] as const;

/** The artifact is of a kind that came after this page was opened. */
export class UnknownKindError extends Error {}

export const isUnknownKind = (kind: unknown) => typeof kind === 'string' && !AI_ARTIFACT_KINDS.some(known => known === kind);
