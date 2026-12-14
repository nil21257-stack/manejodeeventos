// db.js — Toda la persistencia vive en localStorage. Sin backend, sin red.
// Soporta VARIOS eventos guardados en el mismo dispositivo (ej. una boda, luego un cumpleaños),
// cada uno con su propia lista de invitados y mesas, independientes entre sí.

const REGISTRY_KEY = 'eventos_pwa_registry_v1';
const ACTIVE_KEY = 'eventos_pwa_active_v1';
const LEGACY_KEY = 'eventos_pwa_v1'; // versión anterior de un solo evento

function normalizeName(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // quita acentos
    .replace(/\s+/g, ' ')
    .trim();
}

function newId(prefix) {
  return prefix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
}

function dataKey(eventId) { return 'eventos_pwa_data_' + eventId; }

const DB = {
  _data: null,
  _activeId: null,

  // ---------- Registro de eventos ----------
  _loadRegistry() {
    try {
      const raw = localStorage.getItem(REGISTRY_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) { return []; }
  },

  _saveRegistry(reg) {
    localStorage.setItem(REGISTRY_KEY, JSON.stringify(reg));
  },

  listEvents() {
    return this._loadRegistry().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  },

  get activeEventId() {
    if (this._activeId) return this._activeId;
    this._activeId = localStorage.getItem(ACTIVE_KEY);
    return this._activeId;
  },

  _migrateLegacyIfNeeded() {
    const reg = this._loadRegistry();
    if (reg.length > 0) return; // ya hay eventos registrados, nada que migrar
    const legacyRaw = localStorage.getItem(LEGACY_KEY);
    let legacyData = null;
    if (legacyRaw) {
      try { legacyData = JSON.parse(legacyRaw); } catch (e) { legacyData = null; }
    }
    const id = newId('ev');
    const data = legacyData || this._defaults();
    if (!data.event) data.event = { name: 'Mi evento', date: '' };
    localStorage.setItem(dataKey(id), JSON.stringify(data));
    const entry = { id, name: data.event.name || 'Mi evento', date: data.event.date || '', updatedAt: Date.now() };
    this._saveRegistry([entry]);
    localStorage.setItem(ACTIVE_KEY, id);
    if (legacyRaw) localStorage.removeItem(LEGACY_KEY);
  },

  createEvent(name) {
    const id = newId('ev');
    const data = this._defaults();
    data.event = { name: name || 'Nuevo evento', date: '' };
    localStorage.setItem(dataKey(id), JSON.stringify(data));
    const reg = this._loadRegistry();
    reg.push({ id, name: data.event.name, date: '', updatedAt: Date.now() });
    this._saveRegistry(reg);
    this.switchEvent(id);
    return id;
  },

  duplicateEvent(id, newName) {
    const raw = localStorage.getItem(dataKey(id));
    if (!raw) return null;
    const data = JSON.parse(raw);
    data.event = { name: newName || (data.event.name + ' (copia)'), date: data.event.date || '' };
    delete data.sync;
    const newIdVal = newId('ev');
    localStorage.setItem(dataKey(newIdVal), JSON.stringify(data));
    const reg = this._loadRegistry();
    reg.push({ id: newIdVal, name: data.event.name, date: data.event.date || '', updatedAt: Date.now() });
    this._saveRegistry(reg);
    return newIdVal;
  },

  switchEvent(id) {
    if (!localStorage.getItem(dataKey(id))) return false;
    localStorage.setItem(ACTIVE_KEY, id);
    this._activeId = id;
    this._data = null; // fuerza recarga
    return true;
  },

  deleteEvent(id) {
    const reg = this._loadRegistry().filter(e => e.id !== id);
    localStorage.removeItem(dataKey(id));
    this._saveRegistry(reg);
    if (this.activeEventId === id) {
      if (reg.length) this.switchEvent(reg[0].id);
      else this.createEvent('Mi evento');
    }
  },

  _touchRegistryEntry() {
    const reg = this._loadRegistry();
    const entry = reg.find(e => e.id === this.activeEventId);
    if (entry) {
      entry.name = this.event.name || 'Mi evento';
      entry.date = this.event.date || '';
      entry.updatedAt = Date.now();
      this._saveRegistry(reg);
    }
  },

  // ---------- Datos del evento activo ----------
  load() {
    this._migrateLegacyIfNeeded();
    if (!this.activeEventId) {
      // No debería pasar tras la migración, pero por si acaso:
      this.createEvent('Mi evento');
    }
    if (this._data) return this._data;
    try {
      const raw = localStorage.getItem(dataKey(this.activeEventId));
      this._data = raw ? JSON.parse(raw) : this._defaults();
    } catch (e) {
      console.error('Error leyendo datos locales, iniciando de cero.', e);
      this._data = this._defaults();
    }
    if (!this._data.event) this._data.event = { name: 'Mi evento', date: '' };
    if (this._data.event.lugar === undefined) this._data.event.lugar = '';
    if (this._data.event.hora === undefined) this._data.event.hora = '';
    if (this._data.event.sheetsUrl === undefined) this._data.event.sheetsUrl = '';
    if (this._data.event.emailjsService === undefined) this._data.event.emailjsService = '';
    if (this._data.event.emailjsTemplate === undefined) this._data.event.emailjsTemplate = '';
    if (this._data.event.emailjsPublicKey === undefined) this._data.event.emailjsPublicKey = '';
    if (this._data.event.invitacion === undefined) this._data.event.invitacion = null; // dataURL base64 o null
    if (!Array.isArray(this._data.guests)) this._data.guests = [];
    if (!Array.isArray(this._data.tables)) this._data.tables = [];
    this._data.guests.forEach(g => {
      if (typeof g.llego !== 'boolean') g.llego = false;
      if (g.titulo === undefined) g.titulo = '';
      if (g.nota === undefined) g.nota = '';
      if (g.confirmado === undefined) g.confirmado = ''; // '', 'si', 'no'
      if (g.correo === undefined) g.correo = '';
      if (g.telefono === undefined) g.telefono = '';
      if (g.ocupacion === undefined) g.ocupacion = '';
      if (g.acompanante === undefined) g.acompanante = ''; // '', 'si', 'no'
      if (g.categoria === undefined) g.categoria = ''; // texto libre: VIP, Oro, Plata, Bronce, etc.
      if (g.asiento === undefined) g.asiento = ''; // número/etiqueta de asiento (para mesas tipo "fila")
      if (g.companionId === undefined) g.companionId = null; // id del invitado "acompañante" generado automáticamente
      if (g.companionOf === undefined) g.companionOf = null; // si ESTE invitado ES un acompañante generado, id de a quién acompaña
    });
    this._data.tables.forEach(t => {
      if (t.capacidad === undefined) t.capacidad = null;
      if (t.etiqueta === undefined) t.etiqueta = '';
      if (t.tipo === undefined) t.tipo = 'mesa'; // 'mesa' (redonda, con capacidad) | 'fila' (asientos numerados, sin mesa física)
    });
    if (!this._data.sync) this._seedLocalState();
    return this._data;
  },

  // Historial local: sin sincronización también se registra la actividad (y las notas) en este dispositivo.
  // Es un estado "local" (sin id): no se sube a ningún lado hasta que se active la sincronización.
  _seedLocalState() {
    const d = this._data;
    const s = { local: true, hashes: {}, tomb: {}, pending: {}, meta: {}, log: [], evHash: '', evUpdatedAt: 0, since: 0,
      dev: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) };
    d.guests.forEach(g => { const k = 'g:' + g.id; s.hashes[k] = this._hashRec(g); s.meta[k] = { n: g.nombre, m: g.mesa, l: !!g.llego }; });
    d.tables.forEach(t => { const k = 't:' + t.id; s.hashes[k] = this._hashRec(t); s.meta[k] = { n: t.name }; });
    d.sync = s;
    s.evHash = this._evHash();
  },

  _defaults() {
    return { event: { name: 'Mi evento', date: '' }, guests: [], tables: [] };
  },

  // Detecta qué registros cambiaron (o se borraron) desde la última vez, les pone fecha de
  // modificación y registra en el historial qué pasó.
  _stamp() {
    const d = this._data;
    const s = d && d.sync;
    if (!s) return;
    if (!s.meta) s.meta = {};
    if (!s.log) s.log = [];
    if (!s.dev) s.dev = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const now = Date.now();
    const seen = {};
    const evs = []; // {k:'add'|'del'|'llego'|'nollego'|'move'|'rename'|'edit', kind:'g'|'t', name, extra}
    [['g', d.guests], ['t', d.tables]].forEach(([t, arr]) => {
      arr.forEach(r => {
        const key = t + ':' + r.id;
        seen[key] = true;
        const h = this._hashRec(r);
        if (s.hashes[key] !== h) {
          const prev = s.meta[key];
          const name = t === 'g' ? r.nombre : r.name;
          let ev = { k: 'edit', kind: t, name };
          if (!prev && !s.hashes[key]) ev = { k: 'add', kind: t, name };
          else if (prev && t === 'g' && prev.l !== r.llego) ev = { k: r.llego ? 'llego' : 'nollego', kind: t, name, extra: (!r.llego && this._uncheckNote && this._uncheckNote.id === r.id) ? this._uncheckNote.note : '' };
          else if (prev && t === 'g' && prev.m !== r.mesa) ev = { k: 'move', kind: t, name, extra: r.mesa || 'sin mesa/fila' };
          else if (prev && prev.n !== name) ev = { k: 'rename', kind: t, name, extra: prev.n };
          evs.push(ev);
          r.updatedAt = now;
          s.hashes[key] = h;
          delete s.tomb[key];
          s.pending[key] = now;
        }
        s.meta[key] = t === 'g' ? { n: r.nombre, m: r.mesa, l: !!r.llego } : { n: r.name };
      });
    });
    Object.keys(s.hashes).forEach(key => {
      if (!seen[key]) {
        const prev = s.meta[key];
        evs.push({ k: 'del', kind: key[0], name: prev ? prev.n : '' });
        delete s.hashes[key]; delete s.meta[key];
        s.tomb[key] = now;
        s.pending[key] = now;
      }
    });
    const eh = this._evHash();
    if (s.evHash !== eh) {
      if (s.evHash) evs.push({ k: 'event', kind: 'e', name: d.event.name });
      s.evHash = eh;
      s.evUpdatedAt = now;
      s.pending['e:e'] = now;
    }
    if (evs.length) this._logEvents(s, evs, now);
    if (!s.id) { s.pending = {}; s.tomb = {}; } // modo local: nada que subir
  },

  _logEvents(s, evs, now) {
    const who = (s && s.persona) ? s.persona : ((typeof Sync !== 'undefined' && Sync.deviceName) ? Sync.deviceName() : 'Dispositivo');
    const add = txt => {
      const id = 'l' + now.toString(36) + Math.random().toString(36).slice(2, 6);
      const e = { id, ts: now, dev: s.dev || '', who, txt };
      s.log.push(e);
      s.pending['l:' + id] = now;
    };
    const q = n => `"${n}"`;
    if (evs.length > 5) {
      const c = { add: 0, del: 0, other: 0 };
      evs.forEach(e => { if (e.k === 'add') c.add++; else if (e.k === 'del') c.del++; else c.other++; });
      const parts = [];
      if (c.add) parts.push(`agregó ${c.add}`);
      if (c.del) parts.push(`eliminó ${c.del}`);
      if (c.other) parts.push(`modificó ${c.other}`);
      add(parts.join(', ') + ' registro(s) de invitados/mesas');
    } else {
      evs.forEach(e => {
        const o = e.kind === 't' ? 'la mesa/fila ' : '';
        const txt = {
          add: e.kind === 't' ? `creó la mesa/fila ${q(e.name)}` : `agregó a ${q(e.name)}`,
          del: e.kind === 't' ? `eliminó la mesa/fila ${q(e.name)}` : `eliminó a ${q(e.name)}`,
          llego: `marcó la llegada de ${q(e.name)}`,
          nollego: `quitó la llegada de ${q(e.name)}` + (e.extra ? ` — ${e.extra}` : ''),
          move: `movió a ${q(e.name)} a ${e.extra}`,
          rename: `cambió ${o}${q(e.extra || '')} a ${q(e.name)}`,
          edit: e.kind === 't' ? `editó la mesa/fila ${q(e.name)}` : `editó a ${q(e.name)}`,
          event: `cambió los datos del evento`
        }[e.k];
        add(txt);
      });
    }
    if (s.log.length > 300) s.log.splice(0, s.log.length - 300);
  },

  save(opts) {
    const noStamp = !!(opts && opts.noStamp);
    try {
      if (!noStamp) this._stamp();
      localStorage.setItem(dataKey(this.activeEventId), JSON.stringify(this._data));
      this._touchRegistryEntry();
    } catch (e) {
      console.error('No se pudo guardar (posible límite de almacenamiento del navegador):', e);
      throw e;
    }
    if (!noStamp && typeof this.onChange === 'function') this.onChange();
  },

  _hashRec(o) {
    const c = Object.assign({}, o);
    delete c.updatedAt;
    return JSON.stringify(c);
  },

  _evHash() {
    const e = this._data.event;
    return JSON.stringify([e.name || '', e.date || '', e.hora || '', e.lugar || '']);
  },

  get event() { return this.load().event; },
  get guests() { return this.load().guests; },
  get tables() { return this.load().tables; },

  saveEvent(name, date, lugar, hora, sheetsUrl, emailjs) {
    const prev = this.load().event;
    emailjs = emailjs || {};
    this._data.event = {
      name: name || 'Mi evento',
      date: date || '',
      lugar: (lugar !== undefined ? lugar : prev.lugar) || '',
      hora: (hora !== undefined ? hora : prev.hora) || '',
      sheetsUrl: (sheetsUrl !== undefined ? sheetsUrl : prev.sheetsUrl) || '',
      emailjsService: (emailjs.service !== undefined ? emailjs.service : prev.emailjsService) || '',
      emailjsTemplate: (emailjs.template !== undefined ? emailjs.template : prev.emailjsTemplate) || '',
      emailjsPublicKey: (emailjs.publicKey !== undefined ? emailjs.publicKey : prev.emailjsPublicKey) || '',
      invitacion: prev.invitacion || null
    };
    this.save();
  },

  setInvitacion(dataUrl) {
    this.load().event.invitacion = dataUrl;
    this.save();
  },

  clearInvitacion() {
    this.load().event.invitacion = null;
    this.save();
  },

  // Busca invitados existentes con el mismo nombre (normalizado). excludeId para ediciones.
  findDuplicates(nombre, excludeId) {
    const n = normalizeName(nombre);
    if (!n) return [];
    return this.guests.filter(g => g.id !== excludeId && normalizeName(g.nombre) === n);
  },

  // ---------- Deshacer ----------
  snapshot() {
    return JSON.parse(JSON.stringify(this.load()));
  },

  restoreSnapshot(snap) {
    const sync = this._data && this._data.sync;
    this._data = JSON.parse(JSON.stringify(snap));
    if (sync) this._data.sync = sync; else delete this._data.sync;
    this.save();
  },

  // ---------- Acompañante automático ----------
  // Crea (si no existe ya) un invitado vinculado "Acompañante de X" en la misma mesa.
  ensureCompanion(guestId) {
    const g = this.guests.find(x => x.id === guestId);
    if (!g || g.companionId) return null;
    const comp = this.addGuest(`Acompañante de ${g.nombre}`, g.mesa, false, '', '', '', { companionOf: g.id });
    g.companionId = comp.id;
    this.save();
    return comp;
  },

  // Quita al acompañante vinculado (si existe).
  removeCompanion(guestId) {
    const g = this.guests.find(x => x.id === guestId);
    if (!g || !g.companionId) return;
    const idx = this.load().guests.findIndex(x => x.id === g.companionId);
    if (idx > -1) this._data.guests.splice(idx, 1);
    g.companionId = null;
    this.save();
  },

  addGuest(nombre, mesa, llego, titulo, nota, confirmado, extra) {
    extra = extra || {};
    const g = {
      id: newId('g'),
      nombre: Safe.text(nombre, 120) || 'Invitado',
      mesa: Safe.text(mesa, 60),
      llego: !!llego,
      titulo: Safe.text(titulo, 30),
      nota: Safe.multiline(nota, 500),
      confirmado: confirmado || '',
      correo: Safe.text(extra.correo, 120),
      telefono: Safe.text(extra.telefono, 40),
      ocupacion: Safe.text(extra.ocupacion, 80),
      acompanante: extra.acompanante || '',
      categoria: Safe.text(extra.categoria, 40),
      asiento: Safe.text(extra.asiento, 20),
      companionId: null,
      companionOf: extra.companionOf || null
    };
    this.load().guests.push(g);
    this._ensureTable(g.mesa);
    this.save();
    return g;
  },

  updateGuest(id, nombre, mesa, titulo, nota, confirmado, extra) {
    const g = this.guests.find(x => x.id === id);
    if (!g) return;
    g.nombre = nombre.trim();
    g.mesa = (mesa || '').trim();
    if (titulo !== undefined) g.titulo = (titulo || '').trim();
    if (nota !== undefined) g.nota = (nota || '').trim();
    if (confirmado !== undefined) g.confirmado = confirmado || '';
    if (extra) {
      if (extra.correo !== undefined) g.correo = (extra.correo || '').trim();
      if (extra.telefono !== undefined) g.telefono = (extra.telefono || '').trim();
      if (extra.ocupacion !== undefined) g.ocupacion = (extra.ocupacion || '').trim();
      if (extra.acompanante !== undefined) g.acompanante = extra.acompanante || '';
      if (extra.categoria !== undefined) g.categoria = (extra.categoria || '').trim();
      if (extra.asiento !== undefined) g.asiento = (extra.asiento || '').toString().trim();
    }
    this._ensureTable(g.mesa);
    // Si este invitado tiene un acompañante vinculado, lo mueve con él a la misma mesa
    if (g.companionId) {
      const comp = this.guests.find(x => x.id === g.companionId);
      if (comp) comp.mesa = g.mesa;
    }
    this.save();
  },

  // note: motivo opcional al quitar la llegada; queda en el historial de actividad
  toggleCheckin(id, note) {
    const g = this.guests.find(x => x.id === id);
    if (!g) return;
    g.llego = !g.llego;
    g.llegoAt = g.llego ? Date.now() : null; // hora de llegada (para estadísticas)
    this._uncheckNote = (!g.llego && note) ? { id, note: String(note).trim().slice(0, 80) } : null;
    try { this.save(); } finally { this._uncheckNote = null; }
    return g.llego;
  },

  deleteGuest(id) {
    const g = this.guests.find(x => x.id === id);
    if (g && g.companionId) {
      const idx = this.load().guests.findIndex(x => x.id === g.companionId);
      if (idx > -1) this._data.guests.splice(idx, 1);
    }
    if (g && g.companionOf) {
      const parent = this.guests.find(x => x.id === g.companionOf);
      if (parent) parent.companionId = null;
    }
    const arr = this.load().guests;
    const i = arr.findIndex(x => x.id === id);
    if (i > -1) arr.splice(i, 1);
    this.save();
  },

  deleteGuests(ids) {
    const set = new Set(ids);
    this._data.guests = this.load().guests.filter(g => !set.has(g.id));
    // Limpia referencias de acompañante que hayan quedado huérfanas
    const existingIds = new Set(this._data.guests.map(g => g.id));
    this._data.guests.forEach(g => {
      if (g.companionId && !existingIds.has(g.companionId)) g.companionId = null;
      if (g.companionOf && !existingIds.has(g.companionOf)) g.companionOf = null;
    });
    this.save();
  },

  moveGuest(id, mesa) {
    this.updateGuest(id, this.guests.find(x => x.id === id).nombre, mesa);
  },

  _ensureTable(name) {
    const n = (name || '').trim();
    if (!n) return;
    if (!this.load().tables.find(t => t.name.toLowerCase() === n.toLowerCase())) {
      this._data.tables.push({ id: newId('t'), name: n, capacidad: null, etiqueta: '', tipo: 'mesa' });
    }
  },

  addTable(name, capacidad, etiqueta, tipo) {
    const n = Safe.text(name, 60);
    if (!n) return null;
    const existing = this.tables.find(t => t.name.toLowerCase() === n.toLowerCase());
    if (existing) return existing;
    const t = {
      id: newId('t'), name: n,
      capacidad: (capacidad || capacidad === 0) ? Number(capacidad) : null,
      etiqueta: (etiqueta || '').trim(),
      tipo: tipo === 'fila' ? 'fila' : 'mesa'
    };
    this.load().tables.push(t);
    this.save();
    return t;
  },

  updateTable(id, name, capacidad, etiqueta, tipo) {
    const t = this.tables.find(x => x.id === id);
    if (!t) return;
    const oldName = t.name;
    t.name = name.trim();
    t.capacidad = (capacidad || capacidad === 0) ? Number(capacidad) : null;
    t.etiqueta = (etiqueta || '').trim();
    if (tipo !== undefined) t.tipo = tipo === 'fila' ? 'fila' : 'mesa';
    if (oldName.toLowerCase() !== t.name.toLowerCase()) {
      this.guests.forEach(g => {
        if (g.mesa.toLowerCase() === oldName.toLowerCase()) g.mesa = t.name;
      });
    }
    this.save();
  },

  deleteTable(id) {
    const t = this.tables.find(x => x.id === id);
    if (!t) return;
    this.guests.forEach(g => { if (g.mesa.toLowerCase() === t.name.toLowerCase()) g.mesa = ''; });
    const i = this.load().tables.findIndex(x => x.id === id);
    if (i > -1) this._data.tables.splice(i, 1);
    this.save();
  },

  // Posición de la mesa en el plano del salón (x: fracción del ancho, y: en unidades de ancho)
  setTablePos(id, x, y) {
    const t = this.tables.find(z => z.id === id);
    if (!t) return;
    t.x = Math.round(x * 1000) / 1000;
    t.y = Math.round(y * 1000) / 1000;
    this.save();
  },

  clearTablePositions() {
    this.tables.forEach(t => { delete t.x; delete t.y; });
    this.save();
  },

  // Reemplaza los datos del evento activo con un respaldo (conserva la sincronización de este dispositivo)
  restoreBackup(obj) {
    if (!obj || !Array.isArray(obj.guests) || !Array.isArray(obj.tables)) throw new Error('Archivo de respaldo inválido');
    const sync = this.load().sync;
    // El archivo puede venir de cualquier parte: se limpia y valida cada registro antes de guardarlo
    const data = Safe.data(obj);
    if (!data.event.name) data.event.name = 'Mi evento';
    if (sync) data.sync = sync;
    this._data = null;
    localStorage.setItem(dataKey(this.activeEventId), JSON.stringify(data));
    this.load();
    this.save();
  },

  guestsInTable(tableName) {
    return this.guests.filter(g => g.mesa.toLowerCase() === tableName.toLowerCase());
  },

  findTableByName(name) {
    const n = (name || '').trim().toLowerCase();
    if (!n) return null;
    return this.tables.find(t => t.name.toLowerCase() === n) || null;
  },

  // Devuelve null si la mesa no existe o no tiene capacidad definida (sin límite).
  // Si existe con capacidad, devuelve {capacidad, ocupados, disponibles, llena}.
  tableAvailability(name, excludeGuestId) {
    const t = this.findTableByName(name);
    if (!t || t.capacidad == null) return null;
    const ocupados = this.guestsInTable(t.name).filter(g => g.id !== excludeGuestId).length;
    return { capacidad: t.capacidad, ocupados, disponibles: t.capacidad - ocupados, llena: ocupados >= t.capacidad };
  },

  // Para mesas tipo "fila": ¿ese número de asiento ya lo tiene otro invitado en esa misma fila?
  seatTaken(mesaName, asiento, excludeGuestId) {
    const a = String(asiento || '').trim();
    if (!a) return false;
    return this.guestsInTable(mesaName).some(g => g.id !== excludeGuestId && String(g.asiento || '').trim() === a);
  },

  overbookedTables() {
    return this.tables
      .filter(t => t.capacidad != null)
      .map(t => ({ table: t, ocupados: this.guestsInTable(t.name).length }))
      .filter(x => x.ocupados > x.table.capacidad);
  },

  bulkImport(rows, replace) {
    if (replace) {
      this._data.guests = [];
      this._data.tables = [];
    }
    // Primero se crean los invitados "principales" (los que no vienen marcados como
    // acompañante de alguien más).
    const mainRows = rows.filter(r => !r.esAcompananteDe);
    const companionRows = rows.filter(r => r.esAcompananteDe);
    const created = [];
    mainRows.forEach(r => {
      if (!r.nombre) return;
      const g = this.addGuest(r.nombre, r.mesa || '', r.llego || false, r.titulo || '', r.nota || '', r.confirmado || '', {
        correo: r.correo, telefono: r.telefono, ocupacion: r.ocupacion, acompanante: r.acompanante,
        categoria: r.categoria, asiento: r.asiento
      });
      created.push({ row: r, guest: g });
    });

    // Luego, las filas marcadas explícitamente como "acompañante de X" se VINCULAN a ese
    // invitado en vez de crear uno nuevo por su cuenta — evita el duplicado al reimportar
    // un CSV exportado desde esta misma app.
    companionRows.forEach(r => {
      if (!r.nombre) return;
      const parentNameNorm = normalizeName(r.esAcompananteDe);
      let parent = created.find(x => normalizeName(x.guest.nombre) === parentNameNorm && !x.guest.companionId)?.guest;
      if (!parent) parent = this.guests.find(g => normalizeName(g.nombre) === parentNameNorm && !g.companionOf && !g.companionId);
      const g = this.addGuest(r.nombre, (parent ? parent.mesa : r.mesa) || '', r.llego || false, r.titulo || '', r.nota || '', r.confirmado || '', {
        correo: r.correo, telefono: r.telefono, ocupacion: r.ocupacion, companionOf: parent ? parent.id : null
      });
      if (parent) parent.companionId = g.id;
    });

    // Si algún principal dice "trae acompañante: sí" pero no vino su fila vinculada
    // explícitamente (ej. viene directo de un Google Form sin esa columna), se genera
    // automático como respaldo — el comportamiento de siempre.
    created.forEach(({ row, guest }) => {
      if (row.acompanante === 'si' && !guest.companionId) this.ensureCompanion(guest.id);
    });

    this.save();
  },

  clearAll() {
    const sync = this.load().sync;
    const ev = this._data.event;
    this._data = this._defaults();
    this._data.event = ev;
    if (sync) this._data.sync = sync;
    this.save();
  },

  exportBackup() {
    const copy = JSON.parse(JSON.stringify(this.load()));
    delete copy.sync; // no exporta la clave de sincronización
    return JSON.stringify(copy, null, 2);
  }
};
