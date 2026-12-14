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

  _newState(url, key, id, ckey, rkey) {
    this._keyBad = false;
    return { url, key, ckey: ckey || '', rkey: rkey || '', id, hashes: {}, tomb: {}, pending: {}, meta: {}, log: [], role: 'admin', dev: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), evHash: '', evUpdatedAt: 0, since: 0 };
  },

  // Dispositivo "principal": activa la sincronización con la URL y clave del script.
  enable(url, key, ckey, rkey) {
    url = (url || '').trim(); key = (key || '').trim(); ckey = (ckey || '').trim(); rkey = (rkey || '').trim();
    if (!Safe.validScriptUrl(url)) throw new Error('La URL debe ser la de tu script de Google (https://script.google.com/…/exec).');
    if (!Safe.strongKey(key)) throw new Error('La clave de administrador debe tener al menos 16 caracteres. Usa el botón "Generar claves".');
    if (!Safe.strongKey(ckey)) throw new Error('La clave de colaborador debe tener al menos 16 caracteres. Usa el botón "Generar claves".');
    if (key === ckey) throw new Error('La clave de administrador y la de colaborador deben ser distintas.');
    if (rkey && (!Safe.strongKey(rkey) || rkey === key || rkey === ckey)) throw new Error('La clave de solo lectura debe tener 16+ caracteres y ser distinta de las otras. O déjala vacía si no la usarás.');
    const id = 'sy' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const old = DB.load().sync;
    const st = this._newState(url, key, id, ckey, rkey);
    if (old) {
      // conserva el historial local y lo sube; lo que ya existe se sube sin volver a registrarlo como "agregado"
      st.log = (old.log || []).slice();
      st.log.forEach(e => { e.dev = st.dev; st.pending['l:' + e.id] = e.ts; });
      st.hashes = Object.assign({}, old.hashes);
      st.meta = Object.assign({}, old.meta);
      const now = Date.now();
      const d = DB.load();
      d.guests.concat(d.tables).forEach(r => { if (!r.updatedAt) r.updatedAt = now; });
      // pendiente = misma fecha que el registro, para que al subirlo quede como "ya enviado" y no se reenvíe en cada revisión
      const byKey = {};
      d.guests.forEach(g => { byKey['g:' + g.id] = g; });
      d.tables.forEach(t => { byKey['t:' + t.id] = t; });
      Object.keys(st.hashes).forEach(k => { st.pending[k] = byKey[k] ? byKey[k].updatedAt : now; });
    }
    DB.load().sync = st;
    try { localStorage.setItem('eventos_pwa_act_seen_' + DB.activeEventId, String(Date.now())); } catch (e) {}
    DB.save();           // _stamp marca todo lo existente como pendiente de subir
    this.start();
    this.syncNow();
  },

  // Código para pegar en los otros dispositivos
  // role: 'admin' | 'collab'. El código de colaborador lleva SOLO la clave de colaborador (el servidor no deja borrar con ella).
  code(role) {
    const s = this.cfg();
    if (!s) return '';
    const collab = (s.role === 'collab' || role === 'collab');
    const o = { u: s.url, i: s.id, n: DB.event.name || '', r: collab ? 'c' : 'a' };
    if (collab) o.k = s.ckey || s.key;            // un dispositivo colaborador solo conoce su clave
    else { o.k = s.key; if (s.ckey) o.c = s.ckey; if (s.rkey) o.l = s.rkey; }
    return 'EV2.' + btoa(unescape(encodeURIComponent(JSON.stringify(o))));
  },

  // Enlace de solo lectura (página ver.html). La clave va después del # (no viaja a ningún servidor al abrir la página).
  // Formato corto V1.<id del script>.<clave>.<id del evento>; si algo no encaja, formato largo EVR.
  viewLink() {
    const s = this.cfg();
    if (!s || !s.rkey || s.role === 'collab') return '';
    return this._viewLinkWith(s, s.rkey);
  },
  _viewLinkWith(s, rkey) {
    const base = new URL('ver.html', location.href).href.split('#')[0];
    const m = String(s.url).match(/^https:\/\/script\.google\.com\/macros\/s\/([A-Za-z0-9_\-]+)\/exec\/?$/);
    if (m && /^[A-Za-z0-9]+$/.test(rkey) && /^[A-Za-z0-9_\-]+$/.test(s.id)) return base + '#V1.' + m[1] + '.' + rkey + '.' + s.id;
    const o = { u: s.url, k: rkey, i: s.id, n: DB.event.name || '' };
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return base + '#EVR.' + b64;
  },

  // Otro dispositivo: crea un evento local enlazado y descarga todo
  join(code) {
    let o;
    try {
      o = JSON.parse(decodeURIComponent(escape(atob((code || '').trim().replace(/^EV[12]\./, '')))));
    } catch (e) { throw new Error('Código inválido. Cópialo completo desde el otro dispositivo.'); }
    if (!o || typeof o !== 'object' || !o.u || !o.k || !o.i) throw new Error('Código inválido.');
    const legacy = /^EV1\./.test((code || '').trim());
    if (!Safe.validScriptUrl(o.u)) throw new Error('El código apunta a una dirección que no es de Google Apps Script. No se usó por seguridad.');
    if (!Safe.id(o.i)) throw new Error('Código inválido.');
    if (!legacy && !Safe.strongKey(o.k)) throw new Error('Código inválido (clave demasiado corta).');
    DB.createEvent(Safe.text(o.n, 100) || 'Evento compartido');
    const st = this._newState(o.u, String(o.k), o.i, o.r === 'c' ? '' : String(o.c || ''), o.r === 'c' ? '' : String(o.l || ''));
    st.role = o.r === 'c' ? 'collab' : 'admin';
    if (o.p) st.persona = Safe.text(o.p, 40);
    if (o.x && o.r === 'c') {            // código de un solo uso: este dispositivo canjea una clave propia en su primera conexión
      st.invite = String(o.k);
      st.key = Safe.randomKey(24);
    }
    DB.load().sync = st;
    try { localStorage.setItem('eventos_pwa_act_seen_' + DB.activeEventId, String(Date.now())); } catch (e) {}
    st.evHash = DB._evHash();   // el nombre por defecto local NO debe pisar el del evento remoto
    DB.save({ noStamp: true });
    this.start();
    this.syncNow();
  },

  // Cambiar las claves (solo administrador). Primero comprueba que el script ya tiene las claves nuevas.
  async setKeys(adminKey, collabKey, readKey) {
    const s = this.cfg();
    if (!s) throw new Error('La sincronización no está activa.');
    if (s.role === 'collab') throw new Error('Solo el administrador puede cambiar las claves.');
    adminKey = (adminKey || '').trim() || s.key; collabKey = (collabKey || '').trim() || s.ckey || ''; readKey = (readKey || '').trim();
    if (!Safe.strongKey(adminKey) || !Safe.strongKey(collabKey)) throw new Error('Cada clave debe tener al menos 16 caracteres. Usa "Generar claves".');
    if (adminKey === collabKey) throw new Error('Las claves deben ser distintas.');
    if (readKey && (!Safe.strongKey(readKey) || readKey === adminKey || readKey === collabKey)) throw new Error('La clave de lectura debe tener 16+ caracteres y ser distinta de las otras.');
    const probe = async key => {
      const r = await this._fetchJson(s, JSON.stringify({ key, id: s.id, since: Date.now() + 1e9, recs: [] }));
      return r;
    };
    let a, c, l = null;
    try { a = await probe(adminKey); c = await probe(collabKey); if (readKey) l = await probe(readKey); }
    catch (e) { throw new Error('No se pudo comprobar con el script (¿hay internet?).'); }
    if (!a.ok || a.role !== 'admin') throw new Error('El script todavía no tiene la clave de administrador nueva. Pégala en el script, guarda y crea una nueva versión de la implementación.');
    if (!c.ok || c.role !== 'colab') throw new Error('El script todavía no tiene la clave de colaborador nueva. Revisa la segunda línea del script.');
    if (readKey && (!l.ok || l.role !== 'lectura')) throw new Error('El script todavía no tiene la clave de lectura nueva (o es una versión anterior del script). Pega el script nuevo y la tercera línea CLAVE_LECTURA.');
    const cur = DB.load().sync;
    cur.key = adminKey; cur.ckey = collabKey; cur.rkey = readKey;
    this._keyBad = false;
    DB.save({ noStamp: true });
    this._setState('ok', '');
    this.syncNow(true);
  },

  // ---- Personas con clave propia (script v5). Solo el administrador. ----
  async _adminOp(body) {
    const s = this.cfg();
    if (!s || s.role === 'collab') throw new Error('Solo el administrador puede gestionar personas.');
    if (!navigator.onLine) throw new Error('Sin conexión.');
    let r;
    try { r = await this._fetchJson(s, JSON.stringify(Object.assign({ key: s.key, id: s.id }, body))); }
    catch (e) { throw new Error('No se pudo comprobar con el script (¿hay internet?).'); }
    if (!r.ok) throw new Error(r.error || 'Error del script');
    if ((Number(r.v) || 0) < 5) throw new Error('Tu script es anterior a la versión 5. Actualízalo (Copiar código del script) para usar claves personales.');
    return r;
  },
  async listPersonas() {
    const r = await this._adminOp({ op: 'p.list' });
    const s = this.cfg();
    return (r.personas || []).map(p => Object.assign({}, p, { code: (s.pcodes || {})[p.pid] || '' }));
  },
  async addPersona(nombre, rol) {
    nombre = Safe.text(nombre, 40);
    if (!nombre) throw new Error('Escribe el nombre de la persona.');
    if (rol !== 'colab' && rol !== 'lectura') throw new Error('Elige el rol.');
    const s = this.cfg();
    const pkey = Safe.randomKey(24);
    const r = await this._adminOp({ op: 'p.add', nombre, rol, pkey, uso: rol === 'colab' ? 'unico' : '' });
    const once = rol === 'colab' && (Number(r.v) || 0) >= 6;   // el script v5 no sabe canjear: el código queda como antes
    let code;
    if (rol === 'lectura') code = this._viewLinkWith(s, pkey);
    else code = this._personCode(s, pkey, nombre, once);
    const cur = DB.load().sync;
    if (!cur.pcodes) cur.pcodes = {};
    cur.pcodes[r.pid] = code;                 // solo queda en este dispositivo (el servidor guarda únicamente el hash)
    DB.save({ noStamp: true });
    return { pid: r.pid, code, once };
  },
  _personCode(s, pkey, nombre, once) {
    const o = { u: s.url, i: s.id, n: DB.event.name || '', r: 'c', k: pkey, p: nombre };
    if (once) o.x = 1;
    return 'EV2.' + btoa(unescape(encodeURIComponent(JSON.stringify(o))));
  },
  // Nuevo código de un solo uso para una persona colaboradora (cambió de celular, venció, etc.)
  async reinvitar(pid, nombre) {
    const s = this.cfg();
    const pkey = Safe.randomKey(24);
    let r;
    try { r = await this._adminOp({ op: 'p.reinvite', pid, pkey }); }
    catch (e) { throw new Error(/desconocida/i.test(e.message) ? 'Para códigos de un solo uso actualiza el script a la versión 6.' : e.message); }
    if ((Number(r.v) || 0) < 6) throw new Error('Para códigos de un solo uso actualiza el script a la versión 6.');
    const code = this._personCode(s, pkey, nombre, true);
    const cur = DB.load().sync;
    if (!cur.pcodes) cur.pcodes = {};
    cur.pcodes[pid] = code;
    DB.save({ noStamp: true });
    return code;
  },
  async personaOp(op, pid) {
    await this._adminOp({ op, pid });
    if (op === 'p.del') { const cur = DB.load().sync; if (cur.pcodes) { delete cur.pcodes[pid]; DB.save({ noStamp: true }); } }
  },

  disable() {
    // Vuelve al modo local: conserva el historial en este dispositivo
    const s = DB.load().sync;
    const keep = { local: true, hashes: s.hashes || {}, tomb: {}, pending: {}, meta: s.meta || {}, log: s.log || [], evHash: s.evHash, evUpdatedAt: 0, since: 0, dev: s.dev };
    DB.load().sync = keep;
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
  syncNow(manual) {
    if (!this.cfg()) return Promise.resolve(false);
    // Si el script rechazó la clave, no se insiste solo (evita llenar el contador de intentos fallidos)
    if (this._keyBad && !manual) return Promise.resolve(false);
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
      if (s0.invite) await this._redeem();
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
      // El servidor manda: su rol y su versión mandan sobre lo que diga la pantalla
      this._keyBad = false;
      cur.srvV = Number(json.v) || 1;
      if (json.role === 'colab' && cur.role !== 'collab') cur.role = 'collab';
      if (json.who) cur.persona = Safe.text(json.who, 40); else if (cur.persona && json.role === 'admin') delete cur.persona;
      let deniedN = 0;
      (json.denied || []).forEach(k => { if (typeof k === 'string') { delete cur.tomb[k]; delete cur.pending[k]; deniedN++; } });
      const firstPull = !cur.since;
      const changed = this._apply(json.recs || [], cur);
      const incoming = firstPull ? [] : (this._incoming || []);
      cur.since = json.now;
      DB.save({ noStamp: true });
      const wasDown = !!this.downSince;
      this._setState('ok', '');
      if (deniedN && this.onNotice) this.onNotice('Solo el administrador puede eliminar: se restauraron ' + deniedN + ' registro(s)');
      if (wasDown && this.onNotice) this.onNotice(recs.length ? `Reconectado: se subieron ${recs.length} cambio(s)` : 'Reconectado: todo al día');
      if (changed) this.lastActivity = Date.now();
      if (changed && this.onApplied) this.onApplied();
      if (incoming.length && this.onIncoming) this.onIncoming(incoming);
      return true;
    } catch (e) {
      console.warn('Sync:', e);
      const msg = String(e.message || e);
      if (/Clave incorrecta/i.test(msg)) {
        this._keyBad = true;
        this._setState('error', 'La clave ya no es válida (¿se cambió en el script?). Pide al administrador un código nuevo y únete de nuevo.');
      } else {
        this._setState('error', /Failed to fetch|NetworkError|Load failed/i.test(msg) ? 'No se pudo conectar con Google (¿sin internet?)' : msg);
      }
      return false;
    } finally {
      this.busy = false;
    }
  },

  // Código de un solo uso: cambia el código recibido por una clave propia de este dispositivo.
  async _redeem() {
    const s = this.cfg();
    let r = await this._fetchJson(s, JSON.stringify({ key: s.invite, id: s.id, op: 'p.redeem', dkey: s.key }));
    if (!r.ok && /Clave incorrecta/i.test(r.error || '')) {
      // quizá ya se canjeó antes (se cortó la respuesta): se prueba con la clave propia
      r = await this._fetchJson(s, JSON.stringify({ key: s.key, id: s.id, since: Date.now() + 1e9, recs: [] }));
      if (!r.ok) { this._keyBad = true; throw new Error('Este código ya fue usado, venció o fue revocado. Pide uno nuevo al administrador.'); }
    }
    if (!r.ok) throw new Error(r.error || 'No se pudo canjear el código');
    const cur = DB.load().sync;
    delete cur.invite;
    if (r.who) cur.persona = Safe.text(r.who, 40);
    DB.save({ noStamp: true });
  },

  // Aplica registros remotos: gana el de fecha más reciente por registro.
  _apply(recs, s) {
    const d = DB.load();
    let changed = false;
    const order = { e: 0, t: 1, g: 2, l: 3 };
    this._incoming = [];
    if (!Array.isArray(recs)) return false;
    // Todo lo que llega de fuera se valida: tipo, id, fecha razonable y textos limpios y con largo máximo.
    // Lo que no pasa la validación se descarta; nunca se guarda el registro "crudo".
    const maxU = Date.now() + 10 * 60 * 1000;
    const clean = [];
    recs.forEach(r => {
      if (!r || typeof r !== 'object' || order[r.t] === undefined) return;
      const u = Number(r.u);
      if (!isFinite(u) || u <= 0) return;
      const o = { t: r.t, u: Math.min(u, maxU), d: r.d ? 1 : 0 };
      if (r.t === 'e') {
        if (o.d) return;
        o.id = 'e'; o.j = Safe.rec('e', r.j);
      } else {
        o.id = Safe.id(r.id);
        if (!o.id) return;
        if (o.d) { if (r.t === 'l') return; }
        else {
          o.j = Safe.rec(r.t, r.j);
          if (!o.j || o.j.id !== o.id) return;
        }
      }
      clean.push(o);
    });
    recs = clean;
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
