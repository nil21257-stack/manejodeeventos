// sync.js — Sincronización opcional entre dispositivos usando un Google Apps Script propio del usuario.
// Cada invitado/mesa tiene fecha de modificación; gana el cambio más reciente por registro.
// Los datos siguen guardándose primero en el dispositivo: sin internet todo funciona igual.

const Sync = {
  busy: false,
  timer: null,
  lastActivity: Date.now(), // último cambio (local o remoto): decide la frecuencia de revisión
  debounce: null,
  state: 'off',        // off | ok | syncing | error | offline
  lastError: '',
  lastOk: 0,
  onApplied: null,     // () => re-render
  onState: null,       // () => actualizar indicador
  downSince: 0,        // desde cuándo no logra sincronizar (0 = bien)
  onNotice: null,      // (texto) => avisar (ej. reconexión)
  onIncoming: null,    // (entradas del historial de OTROS dispositivos) => avisar

  cfg() {
    const s = DB.load().sync;
    return s && s.id ? s : null;
  },

  deviceName() {
    try {
      let n = localStorage.getItem('eventos_pwa_device_name');
      if (!n) { n = 'Dispositivo ' + (10 + Math.floor(Math.random() * 90)); localStorage.setItem('eventos_pwa_device_name', n); }
      return n;
    } catch (e) { return 'Dispositivo'; }
  },
  setDeviceName(n) {
    n = (n || '').trim().slice(0, 30);
    if (!n) return;
    try { localStorage.setItem('eventos_pwa_device_name', n); } catch (e) {}
  },
  role() { const s = this.cfg(); return s && s.role === 'collab' ? 'collab' : 'admin'; },
  // Sin sincronización activa, o con rol administrador: puede borrar.
  canDelete() { return this.role() !== 'collab'; },

  _setState(st, err) {
    this.state = st;
    if (err !== undefined) this.lastError = err;
    if (st === 'ok') { this.lastOk = Date.now(); this.downSince = 0; }
    if ((st === 'error' || st === 'offline') && !this.downSince) this.downSince = Date.now();
    if (st === 'off') this.downSince = 0;
    if (this.onState) this.onState();
  },

  _newState(url, key, id) {
    return { url, key, id, hashes: {}, tomb: {}, pending: {}, meta: {}, log: [], role: 'admin', dev: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), evHash: '', evUpdatedAt: 0, since: 0 };
  },

  // Dispositivo "principal": activa la sincronización con la URL y clave del script.
  enable(url, key) {
    url = (url || '').trim(); key = (key || '').trim();
    if (!/^https:\/\/script\.google\.com\/.+\/exec/.test(url)) throw new Error('La URL debe terminar en /exec (la que da Apps Script al implementar).');
    if (!key) throw new Error('Escribe la clave que pusiste en el script.');
    const id = 'sy' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    DB.load().sync = this._newState(url, key, id);
    try { localStorage.setItem('eventos_pwa_act_seen_' + DB.activeEventId, String(Date.now())); } catch (e) {}
    DB.save();           // _stamp marca todo lo existente como pendiente de subir
    this.start();
    this.syncNow();
  },

  // Código para pegar en los otros dispositivos
  // role: 'admin' | 'collab'. Un colaborador solo puede generar códigos de colaborador.
  code(role) {
    const s = this.cfg();
    if (!s) return '';
    const r = (s.role === 'collab' || role === 'collab') ? 'c' : 'a';
    const o = { u: s.url, k: s.key, i: s.id, n: DB.event.name || '', r };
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
    st.role = o.r === 'c' ? 'collab' : 'admin';
    DB.load().sync = st;
    try { localStorage.setItem('eventos_pwa_act_seen_' + DB.activeEventId, String(Date.now())); } catch (e) {}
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

  // Revisión adaptable: cada 20 s si hubo actividad en los últimos 3 min; cada 60 s si está tranquilo.
  start() {
    this.stop();
    const tick = () => {
      if (!document.hidden && this.cfg()) this.syncNow();
      const idle = Date.now() - this.lastActivity > 180000;
      this.timer = setTimeout(tick, idle ? 60000 : 20000);
    };
    this.timer = setTimeout(tick, 20000);
    this._setState(this.cfg() ? (this.state === 'off' ? 'ok' : this.state) : 'off');
  },

  stop() {
    clearTimeout(this.timer); this.timer = null;
    clearTimeout(this.debounce); this.debounce = null;
  },

  // Llamado tras cada cambio local: espera 2 s por si hay varios seguidos
  schedule() {
    if (!this.cfg()) return;
    this.lastActivity = Date.now();
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.syncNow(), 900);
  },

  pendingCount() {
    const s = this.cfg();
    return s ? Object.keys(s.pending).length : 0;
  },

  // Si ya hay una sincronización en curso, no se descarta: se espera y se repite una vez más
  // (así el botón "Sincronizar ahora" nunca falla solo por coincidir con una automática).
  syncNow() {
    if (!this.cfg()) return Promise.resolve(false);
    if (this._p) { this._again = true; return this._p; }
    this._p = (async () => {
      let r;
      do { this._again = false; r = await this._run(); } while (this._again && r);
      return r;
    })().finally(() => { this._p = null; });
    return this._p;
  },

  async _fetchJson(s, body) {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetch(s.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body });
        const json = await resp.json();
        if (!json.ok && /Clave incorrecta/i.test(json.error || '')) return json; // no tiene sentido reintentar
        if (json.ok) return json;
        lastErr = new Error(json.error || 'Respuesta inválida del servidor');
      } catch (e) { lastErr = e; }
      if (attempt === 0) await new Promise(r => setTimeout(r, 1200)); // reintento rápido ante fallos pasajeros de Google
    }
    throw lastErr;
  },

  async _run() {
    const s0 = this.cfg();
    if (!s0) return false;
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
        if (t === 'l') {
          const e = (s.log || []).find(x => x.id === id);
          if (e) recs.push({ t: 'l', id, u: e.ts, d: 0, j: e });
          else delete s.pending[key];
          return;
        }
        const arr = t === 'g' ? d.guests : d.tables;
        const rec = arr.find(r => r.id === id);
        if (rec) recs.push({ t, id, u: rec.updatedAt || s.pending[key], d: 0, j: rec });
        else recs.push({ t, id, u: s.tomb[key] || s.pending[key], d: 1 });
      });
      const sent = recs.map(r => [r.t + ':' + r.id, r.u]);

      const json = await this._fetchJson(s, JSON.stringify({ key: s.key, id: s.id, since: s.since, recs }));
      if (!json.ok) throw new Error(json.error || 'Respuesta inválida del servidor');

      if (DB.activeEventId !== eventId) return false; // cambió de evento mientras sincronizaba
      const cur = DB.load().sync;
      if (!cur || cur.id !== s.id) return false;
      sent.forEach(([key, u]) => { if (cur.pending[key] <= u) delete cur.pending[key]; });
      const firstPull = !cur.since;
      const changed = this._apply(json.recs || [], cur);
      const incoming = firstPull ? [] : (this._incoming || []);
      cur.since = json.now;
      DB.save({ noStamp: true });
      const wasDown = !!this.downSince;
      this._setState('ok', '');
      if (wasDown && this.onNotice) this.onNotice(recs.length ? `Reconectado: se subieron ${recs.length} cambio(s)` : 'Reconectado: todo al día');
      if (changed) this.lastActivity = Date.now();
      if (changed && this.onApplied) this.onApplied();
      if (incoming.length && this.onIncoming) this.onIncoming(incoming);
      return true;
    } catch (e) {
      console.warn('Sync:', e);
      const msg = String(e.message || e);
      this._setState('error', /Failed to fetch|NetworkError|Load failed/i.test(msg) ? 'No se pudo conectar con Google (¿sin internet?)' : msg);
      return false;
    } finally {
      this.busy = false;
    }
  },

  // Aplica registros remotos: gana el de fecha más reciente por registro.
  _apply(recs, s) {
    const d = DB.load();
    let changed = false;
    const order = { e: 0, t: 1, g: 2, l: 3 };
    this._incoming = [];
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
      if (r.t === 'l') {
        if (!r.j) return;
        if (!s.log) s.log = [];
        if (!s.log.some(x => x.id === r.id)) {
          s.log.push(r.j);
          s.log.sort((a, b) => a.ts - b.ts);
          if (s.log.length > 300) s.log.splice(0, s.log.length - 300);
          if (r.j.dev !== s.dev) this._incoming.push(r.j);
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
          delete s.hashes[key]; delete s.pending[key]; if (s.meta) delete s.meta[key];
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
      if (!s.meta) s.meta = {};
      s.meta[key] = r.t === 'g' ? { n: rec.nombre, m: rec.mesa, l: !!rec.llego } : { n: rec.name };
      delete s.tomb[key]; delete s.pending[key];
      changed = true;
    });
    return changed;
  },

  init() {
    DB.onChange = () => this.schedule();
    window.addEventListener('online', () => this.syncNow());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { this.lastActivity = Date.now(); this.syncNow(); } });
    this.start();
    if (this.cfg()) this.syncNow();
  }
};
