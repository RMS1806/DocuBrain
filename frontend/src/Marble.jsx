import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Bath } from './marble/bath';
import { PALETTES, recipe } from './marble/recipes';

/**
 * A sheet of marbled paper. The same `seed` always gives the same sheet; `sheet` passes a
 * recipe made elsewhere instead.
 *
 * state   'still'  finished paper
 *         'pour'   made in front of the visitor, once, when it first appears
 *         'wet'    ink keeps falling and is never combed. Going from 'wet' to 'still' combs it.
 * drift   how much the bath breathes (0 to 1). Above 0 it draws every frame while on screen.
 * play    the pointer can stir it, and a click adds a drop.
 *
 * The ref gives { drip, swirl } for effects started from outside.
 */
const Marble = forwardRef(function Marble(
  { sheet: given, seed, palette, pattern, drops, state = 'still', drift = 0, play = false, className = '' }, ref,
) {
  const canvas = useRef(null);
  const bath = useRef(null);
  const sheet = useMemo(() => given ?? recipe(seed, { palette, pattern, drops }), [given, seed, palette, pattern, drops]);
  const first = useRef({ sheet, state, drift });

  useEffect(() => {
    const { sheet, state, drift } = first.current;
    const b = new Bath(canvas.current, sheet, { drift });
    if (state === 'pour') b.pour();
    if (state === 'wet') b.pour({ pace: 0.45, wait: true });
    bath.current = b;
    return () => { b.destroy(); bath.current = null; };
  }, []);

  useEffect(() => { bath.current?.setRecipe(sheet); }, [sheet]);
  useEffect(() => { if (state === 'still') bath.current?.comb(); }, [state]);

  useEffect(() => { if (bath.current) { bath.current.drift = drift; bath.current.touch(); } }, [drift]);

  useImperativeHandle(ref, () => ({
    drip: (...args) => bath.current?.drip(...args),
    swirl: (...args) => bath.current?.swirl(...args),
  }), []);

  // On the window, so ink also moves under text and buttons laid over the bath.
  useEffect(() => {
    if (!play) return;
    let before = null;
    const at = (e) => {
      const box = canvas.current.getBoundingClientRect();
      const spot = [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
      return spot.every(v => v >= 0 && v <= 1) ? spot : null;
    };
    const move = (e) => {
      const spot = at(e);
      if (spot && before) bath.current?.stroke(before, spot);
      before = spot;
    };
    const down = (e) => {
      const spot = at(e);
      if (spot && !e.target.closest('a, button, input, label, [data-dry]')) bath.current?.drip(spot);
      before = spot;
    };
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerdown', down, { passive: true });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerdown', down);
    };
  }, [play]);

  return <canvas ref={canvas} aria-hidden="true" className={className} style={{ backgroundColor: PALETTES[sheet.palette][2] }} />;
});

export default Marble;
