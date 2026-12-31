import { readFileSync } from 'node:fs';
import path from 'node:path';
import { AI_ARTIFACT_KINDS, KIND_FACTS } from './ai-artifact-kinds';

it('counts every kind that can read a company metric in the measure of the goals', () => {
  const sql = readFileSync(path.join(__dirname, '../../../scripts/measure-goals.sql'), 'utf8');
  const counted = AI_ARTIFACT_KINDS.filter(kind => sql.includes(`kind = '${kind}'`));
  expect(counted).toEqual(AI_ARTIFACT_KINDS.filter(kind => KIND_FACTS[kind].readsMetrics));
});
