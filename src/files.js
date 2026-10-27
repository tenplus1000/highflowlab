// Songs as files on the local server (tools/serve.py): the page saves every change to the
// song's file, and picks up the file when something else (an editor, an agent) changed it.
// Without the server the page keeps working on browser storage alone.

const CURRENT_KEY = 'highflowlab:current';
const CHECK_MS = 1500;
const SAVE_MS = 300;

const enc = (id) => encodeURIComponent(id);

export class SongFiles {
  constructor({ onRemote, onGone }) {
    this.onRemote = onRemote;
    this.onGone = onGone;   // () when the file is no longer there (renamed elsewhere)   // (song, { conflict }) when the file holds something newer
    this.id = null;
    this.version = null;
    this.pending = null;        // song waiting to be written
    this.timer = 0;
    this.writing = null;
    this.checking = false;
  }

  get on() {
    return this.id !== null;
  }

  static current() {
    try { return localStorage.getItem(CURRENT_KEY); } catch { return null; }
  }

  static remember(id) {
    try { localStorage.setItem(CURRENT_KEY, id); } catch { /* no storage */ }
  }

  // The songs on the server, or null when there is no server.
  async list() {
    try {
      const r = await fetch('/api/songs');
      if (!r.ok) return null;
      return (await r.json()).songs;
    } catch {
      return null;
    }
  }

  async create(title, song) {
    const r = await fetch('/api/songs', { method: 'POST', body: JSON.stringify({ title, song }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  async open(id) {
    const r = await fetch(`/api/songs/${enc(id)}`);
    if (!r.ok) return null;
    const got = await r.json();
    this.id = id;
    this.version = got.version;
    SongFiles.remember(id);
    setInterval(() => this.check(), CHECK_MS);
    return got.song;
  }

  save(song) {
    if (!this.on) return;
    this.pending = JSON.stringify(song);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), SAVE_MS);
  }

  async flush() {
    clearTimeout(this.timer);
    if (this.writing) await this.writing;
    if (!this.pending) return;
    const text = this.pending;
    this.pending = null;
    this.writing = (async () => {
      try {
        const r = await fetch(`/api/songs/${enc(this.id)}`, {
          method: 'PUT',
          body: `{"base":${JSON.stringify(this.version)},"song":${text}}`,
        });
        const out = await r.json();
        if (r.status === 409) {
          this.version = out.version;
          this.onRemote(out.song, { conflict: true });
        } else if (r.ok) {
          this.version = out.version;
        } else if (r.status === 404) {
          this.onGone?.();                      // renamed or moved away: do not write it back
        } else {
          this.pending = this.pending || text;   // try again with the next change
        }
      } catch {
        this.pending = this.pending || text;
      }
    })();
    await this.writing;
    this.writing = null;
  }

  // Load the file when someone else wrote it (never while a change of ours is on its way).
  async check() {
    if (!this.on || this.checking || this.pending || this.writing || document.hidden) return;
    this.checking = true;
    try {
      const r = await fetch(`/api/songs/${enc(this.id)}?v`);
      if (!r.ok) return;
      const { version } = await r.json();
      if (version === this.version || this.pending || this.writing) return;
      const full = await (await fetch(`/api/songs/${enc(this.id)}`)).json();
      if (this.pending || this.writing) return;
      this.version = full.version;
      this.onRemote(full.song, { conflict: false });
    } catch {
      /* server gone for a moment */
    } finally {
      this.checking = false;
    }
  }

  async beat() {
    if (!this.on) return null;
    try {
      const r = await fetch(`/api/beats/${enc(this.id)}`);
      return r.ok ? await r.blob() : null;
    } catch {
      return null;
    }
  }

  async putBeat(file) {
    if (!this.on) return false;
    try {
      const r = await fetch(`/api/beats/${enc(this.id)}?name=${enc(file.name)}`, { method: 'PUT', body: file });
      return r.ok;
    } catch {
      return false;
    }
  }
}
