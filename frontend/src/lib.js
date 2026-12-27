import { useCallback, useEffect, useRef, useState } from 'react';
import { apiJson, describe } from './api';

export const EASE_OUT = [0.23, 1, 0.32, 1];
export const EASE_IN_OUT = [0.77, 0, 0.175, 1];

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const shortDate = (iso, options) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...options });
/** Older documents may carry 'completed', which means the same. */
export const isReady = (doc) => doc.status === 'ready' || doc.status === 'completed';
export const bookTitle = (filename) => filename.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ');

/** GET `path`, and again whenever it changes or `reload` is called. Old data stays up meanwhile. */
export const useRemote = (path) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const wanted = useRef(path);
  const reload = useCallback(async () => {
    wanted.current = path;
    try {
      const fresh = await apiJson(path);
      if (wanted.current === path) { setData(fresh); setError(''); }
    } catch (err) {
      if (wanted.current === path) setError(describe(err));
    }
  }, [path]);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, setError, reload };
};

/**
 * Things that lie on top of each other and take turns: book pages, flashcards. Returns the pile,
 * oldest first; the last entry is the current one. Going forward, the old one leaves (`away`) and
 * uncovers the new. Going back, the new one `arrives` on top. Every turn is its own entry with its
 * own height (`z`), so quick turns can overlap, and each is dropped once its animation is over.
 */
export const usePile = (value, isForward, seconds) => {
  const [pile, setPile] = useState([{ id: 0, value, z: 0 }]);
  const current = pile[pile.length - 1];
  if (current.value !== value) {
    const forward = isForward(current.value);
    setPile([...pile.slice(0, -1), { ...current, left: true, away: forward },
      { id: current.id + 1, value, z: current.z + (forward ? -1 : 1), arrives: !forward }]);
  }
  useEffect(() => {
    if (!current.id) return;
    const timer = setTimeout(() => setPile(all => all.filter(entry => entry.id >= current.id)), seconds * 1000 + 80);
    return () => clearTimeout(timer);
  }, [current.id, seconds]);
  return pile;
};
