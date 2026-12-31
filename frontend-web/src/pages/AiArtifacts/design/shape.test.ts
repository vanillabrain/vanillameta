import { expect, it } from 'vitest';
import { keepPlace } from './shape';

it('leaves the headline where it is when a small line above it grows higher than its line of writing gives way', () => {
  document.body.innerHTML =
    '<section><span style="display: inline-flex; height: 40px">작은 글</span><h1>제목</h1></section>';
  const label = document.querySelector('span');
  const px = (name: 'height' | 'marginTop' | 'marginBottom') => parseFloat(label.style[name]) || 0;
  // As a browser lays it out: a line of writing is never lower than its own letters, whatever the margin below says.
  const line = () => px('marginTop') + px('height') + Math.max(px('marginBottom'), -14);
  label.getBoundingClientRect = () => new DOMRect(0, px('marginTop'), 100, px('height'));
  document.querySelector('h1').getBoundingClientRect = () => new DOMRect(0, line(), 400, 80);
  document.querySelector('section').getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  keepPlace(label, () => {
    label.style.height = '64px';
  });
  expect(label.style.height).toBe('64px');
  expect(line()).toBeCloseTo(40, 0);
});
