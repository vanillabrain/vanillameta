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

it.each([
  ['the paragraph in the middle', '<p>North</p><p id="a">Total 5</p><p>South</p>', 'Total 5', 'North', 'South'],
  ['a cell', '<table><tr><td>A</td><td id="a">B</td><td>C</td></tr></table>', 'B', 'A', 'C'],
])('reads what is around %s when the mark ends at an element', (_, html, text, before, after) => {
  const selection = select(html, '#a');
  const range = document.createRange();
  range.selectNode(root.querySelector('#a') as Node);
  for (const mark of ['contents', 'node']) {
    if (mark === 'contents') range.selectNodeContents(root.querySelector('#a') as Node);
    else range.selectNode(root.querySelector('#a') as Node);
    selection.removeAllRanges();
    selection.addRange(range);
    const part = partIn(root, selection);
    expect([part?.text, part?.before.trim(), part?.after.trim()]).toEqual([text, before, after]);
  }
});

it('takes only what is inside when the mark runs past the end of the artifact', () => {
  const selection = select('<p>North</p><p id="a">Total <b>5</b></p>', '#a');
  const next = document.createElement('p');
  next.textContent = 'Footer';
  root.after(next);
  const range = document.createRange();
  range.setStart(root.querySelector('#a')?.firstChild as Node, 0);
  range.setEnd(next.firstChild as Node, 3);
  selection.removeAllRanges();
  selection.addRange(range);
  expect(partIn(root, selection)).toEqual({ text: 'Total 5', before: ' North', after: '' });
  selection.removeAllRanges();
  selection.selectAllChildren(next);
  expect(partIn(root, selection)).toBeNull();
  next.remove();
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
