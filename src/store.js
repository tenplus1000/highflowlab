// Local persistence: the song in localStorage, the beat file in IndexedDB.
// Everything is wrapped so the page still works when storage is unavailable.

import { normalizeSong } from './model.js';

const SONG_KEY = 'highflowlab:song';
const DB = 'highflowlab';
const STORE = 'beats';

export function loadSong() {
  try {
    const raw = localStorage.getItem(SONG_KEY);
    return raw ? normalizeSong(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

let pending = 0;
export function saveSong(song) {
  clearTimeout(pending);
  pending = setTimeout(() => {
    try { localStorage.setItem(SONG_KEY, JSON.stringify(song)); } catch { /* storage full or blocked */ }
  }, 250);
}

function db() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveBeat(name, blob) {
  try {
    const d = await db();
    await new Promise((resolve, reject) => {
      const tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ name, blob }, 'current');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* keep going without a stored beat */ }
}

export async function loadBeat() {
  try {
    const d = await db();
    return await new Promise((resolve) => {
      const req = d.transaction(STORE).objectStore(STORE).get('current');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
