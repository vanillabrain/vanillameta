import { expect, it } from 'vitest';
import { AI_ARTIFACT_KINDS as SERVER_KINDS, KIND_FACTS } from '../../../backend-api/src/ai-artifacts/ai-artifact-kinds';
import en from '@/i18n/locales/en';
import ko from '@/i18n/locales/ko';
import { STUCK } from '@/pages/AiArtifacts/autosave';
import { CARDS } from '@/pages/AiArtifacts/NewArtifact';
import { AI_KINDS } from '@/pages/Dashboard/ArtifactLibrary';
import { AI_ARTIFACT_KINDS } from './aiArtifactKinds';
import type { AiArtifactKind } from './aiArtifactService';

it('knows the same kinds as the server', () => {
  expect([...AI_ARTIFACT_KINDS].sort()).toEqual([...SERVER_KINDS].sort());
});

it.each([
  ['ko', ko],
  ['en', en],
])('has every text of every kind in %s', (_language, texts) => {
  const whysOf = (kind: AiArtifactKind) =>
    STUCK.filter(state => state !== 'imagesTooLarge' || KIND_FACTS[kind].showsImages).map(state => `state.${state}Why`);
  const keys = AI_ARTIFACT_KINDS.flatMap(kind => [
    AI_KINDS[kind].label,
    `aiArtifact.new.${kind}`,
    `aiArtifact.new.${kind}Hint`,
    ...(CARDS[kind].start ? ['untitled', 'notMade', ...whysOf(kind)].map(key => `aiArtifact.${kind}.${key}`) : []),
  ]);
  const textOf = (key: string) => key.split('.').reduce<unknown>((part, name) => part?.[name], texts);
  expect(keys.filter(key => typeof textOf(key) !== 'string')).toEqual([]);
});
