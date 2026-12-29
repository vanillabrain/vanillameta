import { expect, it } from 'vitest';
import { partFromFrame, partIn } from './selectedPart';

const root = document.createElement('div');
const select = (html: string, from: string, to = from) => {
  root.innerHTML = html;
  document.body.append(root);
  const range = document.createRange();
  range.setStart(root.querySelector(from)?.firstChild as Node, 0);
  const end = root.querySelector(to)?.firstChild as Text;
  range.setEnd(end, end.length);
  const selection = document.getSelection() as Selection;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
};

it('tells the same words in two places apart by what stands around them', () => {
  const html = '<p>North</p><p id="a">Total 5</p><p>South</p><p id="b">Total 5</p><p>End</p>';
  const first = partIn(root, select(html, '#a'));
  const second = partIn(root, select(html, '#b'));
  expect(first?.text).toBe(second?.text);
  expect(first?.before.trim()).toBe('North');
  expect(second?.before).toContain('South');
  expect(second?.after.trim()).toBe('End');
});

it('takes nothing from outside the artifact, and nothing when nothing is marked', () => {
  const selection = select('<p id="a">x</p>', '#a');
  expect(partIn(document.createElement('div'), selection)).toBeNull();
  selection.removeAllRanges();
  expect(partIn(root, selection)).toBeNull();
});

it('leaves the middle of a long part out, and never half a character', () => {
  const part = partFromFrame({ selected: { text: `start${'😀'.repeat(4000)}end`, before: '😀'.repeat(400), after: '' } });
  expect(part?.text.length).toBeLessThanOrEqual(5000);
  expect(part?.text.startsWith('start')).toBe(true);
  expect(part?.text.endsWith('end')).toBe(true);
  expect(part?.text).toContain('[...]');
  expect(part?.before.length).toBeLessThanOrEqual(300);
  const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(^|[^\ud800-\udbff])[\udc00-\udfff]/;
  expect(`${part?.text} ${part?.before}`).not.toMatch(lone);
});

it('ignores what is no selection', () => {
  expect(partFromFrame({ scriptsOff: true })).toBeUndefined();
  expect(partFromFrame({ selected: 'x' })).toBeUndefined();
  expect(partFromFrame({ selected: null })).toBeNull();
  expect(partFromFrame({ selected: { text: ' ', before: '', after: '' } })).toBeNull();
});
