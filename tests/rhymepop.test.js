import test from 'node:test';
import assert from 'node:assert/strict';
import { loudColor } from '../src/rhymepop.js';

test('a rhyme group colour is turned up loud and keeps its hue', () => {
  assert.equal(loudColor('#facc15'), 'hsl(48 100% 53%)');    // bright already: only saturated
  assert.equal(loudColor('#4f46e5'), 'hsl(243 100% 75%)');    // deep indigo lifted to read on the dark page
  assert.equal(loudColor('#808080'), 'hsl(0 0% 56%)');        // grey stays grey
  assert.equal(loudColor(null), '#ffd23f');
});
