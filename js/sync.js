// sync.js — Sincronización opcional entre dispositivos usando un Google Apps Script propio del usuario.
// Cada invitado/mesa tiene fecha de modificación; gana el cambio más reciente por registro.
// Los datos siguen guardándose primero en el dispositivo: sin internet todo funciona igual.

const Sync = {
  busy: false,
  timer: null,
  debounce: null,
  state: 'off',        // off | ok | syncing | error | offline
  lastError: '',
  lastOk: 0,
  onApplied: null,     // () => re-render
  onState: null,       // () => actualizar indicador

  cfg() {
    const s = DB.load().sync;
    return s && s.id ? s : null;
  },

  _setState(st, err) {
    this.state = st;
    if (err !== undefined) this.lastError = err;
    if (st === 'ok') this.lastOk = Date.now();
    if (this.onState) this.onState();
  },

  _newState(url, key, id) {
    return { url, key, id, hashes: {}, tomb: {}, pending: {}, evHash: '', evUpdatedAt: 0, since: 0 };
  },

  // Dispositivo "principal": activa la sincronización con la URL y clave del script.
  enable(url, key) {
    url = (url || '').trim(); key = (key || '').trim();
    if (!/^https:\/\/script\.google\.com\/.+\/exec/.test(url)) throw new Error('La URL debe terminar en /exec (la que da Apps Script al implementar).');
    if (!key) throw new Error('Escribe la clave que pusiste en el script.');
    const id = 'sy' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    DB.load().sync = this._newState(url, key, id);
    DB.save();           // _stamp marca todo lo existente como pendiente de subir
    this.start();
    this.syncNow();
  },

  // Código para pegar en los otros dispositivos
  code() {
    const s = this.cfg();
    if (!s) return '';
    const o = { u: s.url, k: s.key, i: s.id, n: DB.event.name || '' };
    return 'EV1.' + btoa(unescape(encodeURIComponent(JSON.stringify(o))));
  },

  // Otro dispositivo: crea un evento local enlazado y descarga todo
  join(code) {
    let o;
    try {
      o = JSON.parse(decodeURIComponent(escape(atob((code || '').trim().replace(/^EV1\./, '')))));
    } catch (e) { throw new Error('Código inválido. Cópialo completo desde el otro dispositivo.'); }
    if (!o || !o.u || !o.k || !o.i) throw new Error('Código inválido.');
    DB.createEvent(o.n || 'Evento compartido');
    const st = this._newState(o.u, o.k, o.i);
    DB.load().sync = st;
    st.evHash = DB._evHash();   // el nombre por defecto local NO debe pisar el del evento remoto
    DB.save({ noStamp: true });
    this.start();
    this.syncNow();
  },

  disable() {
    delete DB.load().sync;
    DB.save({ noStamp: true });
    this.stop();
    this._setState('off', '');
  },

  start() {
    this.stop();
    this.timer = setInterval(() => { if (!document.hidden) this.syncNow(); }, 20000);
    this._setState(this.cfg() ? (this.state === 'off' ? 'ok' : this.state) : 'off');
  },

  stop() {
    clearInterval(this.timer); this.timer = null;
    clearTimeout(this.debounce); this.debounce = null;
  },

  // Llamado tras cada cambio local: espera 2 s por si hay varios seguidos
  schedule() {
    if (!this.cfg()) return;
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.syncNow(), 2000);
  },

  pendingCount() {
    const s = this.cfg();
    return s ? Object.keys(s.pending).length : 0;
  },

  async syncNow() {
    const s0 = this.cfg();
    if (!s0 || this.busy) return false;
    if (!navigator.onLine) { this._setState('offline'); return false; }
    this.busy = true;
    this._setState('syncing');
    const eventId = DB.activeEventId;
    try {
      DB._stamp();
      const d = DB.load();
      const s = d.sync;
      const recs = [];
      Object.keys(s.pending).forEach(key => {
        const t = key[0], id = key.slice(2);
        if (t === 'e') {
          recs.push({ t: 'e', id: 'e', u: s.evUpdatedAt, d: 0, j: { name: d.event.name, date: d.event.date, hora: d.event.hora, lugar: d.event.lugar } });
          return;
        }
        const arr = t === 'g' ? d.guests : d.tables;
        const rec = arr.find(r => r.id === id);
        if (rec) recs.push({ t, id, u: rec.updatedAt || s.pending[key], d: 0, j: rec });
        else recs.push({ t, id, u: s.tomb[key] || s.pending[key], d: 1 });
      });
      const sent = recs.map(r => [r.t + ':' + r.id, r.u]);

      const resp = await fetch(s.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ key: s.key, id: s.id, since: s.since, recs })
      });
      const json = await resp.json();
      if (!json.ok) throw new Error(json.error || 'Respuesta inválida del servidor');

      if (DB.activeEventId !== eventId) return false; // cambió de evento mientras sincronizaba
      const cur = DB.load().sync;
      if (!cur || cur.id !== s.id) return false;
      sent.forEach(([key, u]) => { if (cur.pending[key] <= u) delete cur.pending[key]; });
      const changed = this._apply(json.recs || [], cur);
      cur.since = json.now;
      DB.save({ noStamp: true });
      this._setState('ok', '');
      if (changed && this.onApplied) this.onApplied();
      return true;
    } catch (e) {
      console.warn('Sync:', e);
      this._setState('error', String(e.message || e));
      return false;
    } finally {
      this.busy = false;
    }
  },

  // Aplica registros remotos: gana el de fecha más reciente por registro.
  _apply(recs, s) {
    const d = DB.load();
    let changed = false;
    const order = { e: 0, t: 1, g: 2 };
    recs.sort((a, b) => order[a.t] - order[b.t]);
    recs.forEach(r => {
      if (r.t === 'e') {
        if (r.j && Number(r.u) > (s.evUpdatedAt || 0)) {
          ['name', 'date', 'hora', 'lugar'].forEach(k => { if (r.j[k] !== undefined) d.event[k] = r.j[k]; });
          s.evUpdatedAt = Number(r.u);
          s.evHash = DB._evHash();
          changed = true;
        }
        return;
      }
      const arr = r.t === 'g' ? d.guests : d.tables;
      const key = r.t + ':' + r.id;
      const idx = arr.findIndex(x => x.id === r.id);
      const local = idx > -1 ? arr[idx] : null;
      const u = Number(r.u);

      if (r.d) {
        if (local && (local.updatedAt || 0) < u) { arr.splice(idx, 1); changed = true; }
        if (!local || (local.updatedAt || 0) < u) {
          delete s.hashes[key]; delete s.pending[key];
          s.tomb[key] = Math.max(u, s.tomb[key] || 0);
        }
        return;
      }
      if (local && u <= (local.updatedAt || 0)) return;
      if (!local && s.tomb[key] && s.tomb[key] >= u) return; // lo borré yo después

      const rec = Object.assign({}, r.j, { updatedAt: u });
      if (r.t === 't') {
        // Misma mesa creada en dos dispositivos con ids distintos: se queda una sola (id menor)
        const dup = d.tables.find(x => x.id !== rec.id && x.name.toLowerCase() === String(rec.name).toLowerCase());
        if (dup) {
          if (rec.id < dup.id) {
            d.tables.splice(d.tables.indexOf(dup), 1);
          } else {
            s.tomb[key] = Date.now(); s.pending[key] = s.tomb[key];
            return;
          }
        }
      }
      if (local) arr[idx] = rec; else arr.push(rec);
      s.hashes[key] = DB._hashRec(rec);
      delete s.tomb[key]; delete s.pending[key];
      changed = true;
    });
    return changed;
  },

  init() {
    DB.onChange = () => this.schedule();
    window.addEventListener('online', () => this.syncNow());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.syncNow(); });
    this.start();
    if (this.cfg()) this.syncNow();
  }
};
