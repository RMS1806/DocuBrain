import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_STEPS, PALETTES, recipe } from './recipes.js';

test('a file name always gives the same cover, and another name gives another', () => {
  assert.deepEqual(recipe('Biology notes.pdf'), recipe('Biology notes.pdf'));
  assert.notDeepEqual(recipe('Biology notes.pdf'), recipe('Biology notes 2.pdf'));
});

test('every recipe fits the shader and uses real inks', () => {
  for (let i = 0; i < 300; i++) {
    const { palette, steps } = recipe(`file ${i}`);
    assert.ok(steps.length <= MAX_STEPS);
    for (const s of steps.filter(s => s.drop)) {
      assert.ok(PALETTES[palette][s.ink], `ink ${s.ink} in ${palette}`);
      assert.ok(s.r > 0);
    }
  }
});
