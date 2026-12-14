// safe.js — Utilidades de seguridad: limpieza de textos, validación de registros que llegan de fuera
// (sincronización, respaldos, importaciones), protección contra fórmulas en CSV y claves aleatorias.
// Se carga PRIMERO (antes de db.js).

const Safe = {
  // Escapa texto para insertarlo dentro de HTML o de un atributo entre comillas.
  esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  },

  // Texto de una sola línea: sin caracteres de control, sin etiquetas HTML, recortado.
  text(s, max) {
    if (s == null) return '';
    s = String(s).replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ');
    s = Safe._stripTags(s).replace(/\s+/g, ' ').trim();
    return max ? s.slice(0, max) : s;
  },

  // Texto de varias líneas (notas): conserva saltos de línea.
  multiline(s, max) {
    if (s == null) return '';
    s = String(s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029]+/g, ' ');
    s = Safe._stripTags(s).replace(/[ \t]+/g, ' ').trim();
    return max ? s.slice(0, max) : s;
  },

  // Quita etiquetas HTML evidentes (<script>, <img ...>, </b>, <!-- -->). "Juan <3" no se toca.
  _stripTags(s) {
    let prev;
    do { prev = s; s = s.replace(/<\/?[a-zA-Z!?][^>]*>/g, ''); } while (s !== prev);
    return s;
  },

  id(v) {
    v = String(v == null ? '' : v);
    return /^[A-Za-z0-9_\-]{1,64}$/.test(v) ? v : null;
  },

  _idOrNull(v) { return v == null || v === '' ? null : Safe.id(v); },
  _oneOf(v, list) { return list.indexOf(v) > -1 ? v : ''; },
  _num(v) { v = Number(v); return isFinite(v) ? v : null; },

  // Registros de invitado, mesa/fila, evento y actividad. Devuelve el registro limpio o null si no sirve.
  rec(type, j) {
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    if (type === 'g') {
      const id = Safe.id(j.id); const nombre = Safe.text(j.nombre, 120);
      if (!id || !nombre) return null;
      const g = {
        id, nombre,
        mesa: Safe.text(j.mesa, 60), llego: !!j.llego,
        titulo: Safe.text(j.titulo, 30), nota: Safe.multiline(j.nota, 500),
        confirmado: Safe._oneOf(j.confirmado, ['si', 'no']),
        correo: Safe.text(j.correo, 120), telefono: Safe.text(j.telefono, 40),
        ocupacion: Safe.text(j.ocupacion, 80), acompanante: Safe._oneOf(j.acompanante, ['si', 'no']),
        categoria: Safe.text(j.categoria, 40), asiento: Safe.text(j.asiento, 20),
        companionId: Safe._idOrNull(j.companionId), companionOf: Safe._idOrNull(j.companionOf)
      };
      if (j.llegoAt != null) g.llegoAt = Safe._num(j.llegoAt);
      return g;
    }
    if (type === 't') {
      const id = Safe.id(j.id); const name = Safe.text(j.name, 60);
      if (!id || !name) return null;
      const t = { id, name, capacidad: j.capacidad == null || j.capacidad === '' ? null : Safe._num(j.capacidad),
        etiqueta: Safe.text(j.etiqueta, 60), tipo: j.tipo === 'fila' ? 'fila' : 'mesa' };
      if (t.capacidad != null && (t.capacidad < 0 || t.capacidad > 10000)) t.capacidad = null;
      if (j.x != null && j.y != null) {
        const x = Safe._num(j.x), y = Safe._num(j.y);
        if (x != null && y != null) { t.x = Math.min(Math.max(x, -1), 2); t.y = Math.min(Math.max(y, -1), 200); }
      }
      return t;
    }
    if (type === 'e') {
      return { name: Safe.text(j.name, 100), date: Safe.text(j.date, 12), hora: Safe.text(j.hora, 8), lugar: Safe.text(j.lugar, 120) };
    }
    if (type === 'l') {
      const id = Safe.id(j.id); const ts = Safe._num(j.ts);
      if (!id || !ts) return null;
      return { id, ts, dev: Safe.text(j.dev, 40), who: Safe.text(j.who, 30), txt: Safe.text(j.txt, 200) };
    }
    return null;
  },

  // Respaldo / datos completos de un evento (restaurar copia, etc.)
  data(obj) {
    const guests = [], tables = [];
    (obj.guests || []).forEach(g => { const c = Safe.rec('g', g); if (c) { if (g.updatedAt) c.updatedAt = Safe._num(g.updatedAt) || 0; guests.push(c); } });
    (obj.tables || []).forEach(t => { const c = Safe.rec('t', t); if (c) { if (t.updatedAt) c.updatedAt = Safe._num(t.updatedAt) || 0; tables.push(c); } });
    const ev = Object.assign({}, obj.event || {});
    const e = Safe.rec('e', ev);
    ['name', 'date', 'hora', 'lugar'].forEach(k => { ev[k] = e[k]; });
    return { event: ev, guests, tables };
  },

  // Evita que Excel/Sheets interpreten una celda como fórmula. Los teléfonos y números se dejan igual.
  cell(v) {
    let s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s) && !/^[+\-]?[\d\s().\-]*\d[\d\s().\-]*$/.test(s)) s = "'" + s;
    return s;
  },

  // Solo se aceptan URLs de Google Apps Script (así un código ajeno no puede enviar tus datos a otro servidor).
  validScriptUrl(u) {
    return /^https:\/\/script\.google\.com\/(macros\/s\/|a\/macros\/[A-Za-z0-9_.\-]+\/s\/)[A-Za-z0-9_\-]+\/exec\/?$/.test(String(u || '').trim());
  },

  // Clave aleatoria larga (sin caracteres que se confundan: 0/O, 1/l/I)
  randomKey(n) {
    n = n || 24;
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    const out = [];
    const buf = new Uint32Array(n);
    (self.crypto || window.crypto).getRandomValues(buf);
    for (let i = 0; i < n; i++) out.push(abc[buf[i] % abc.length]);
    return out.join('');
  },

  strongKey(k) {
    k = String(k || '').trim();
    return k.length >= 16 && !/^CAMBIA/i.test(k);
  }
};
if (typeof window !== 'undefined') window.Safe = Safe;
