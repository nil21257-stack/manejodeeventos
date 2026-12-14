/** @OnlyCurrentDoc */
// Manejo de eventos — servidor de sincronización (Google Apps Script) · versión 6
// 1) Reemplaza las TRES claves de abajo por las que genera la app (botón "Generar claves" → "Copiar las líneas de claves").
//    Cada clave debe tener al menos 16 caracteres. La de colaborador NO puede eliminar nada.
//    La de lectura (opcional) solo puede VER: nombre, mesa y si llegó (sin teléfonos, correos, notas ni historial).
// 2) Implementar > Nueva implementación > Aplicación web.  Ejecutar como: Yo  |  Quién tiene acceso: Cualquier persona.
// 3) Copia la URL (termina en /exec) y pégala en la app.
// v5: además de estas claves compartidas, el administrador puede crear CLAVES PERSONALES desde la app (🔄 → 👥 Personas).
//     Cada persona tiene su nombre y su rol (colaborador o solo lectura), queda ligada a UN evento y se puede revocar sin tocar a las demás.
//     Se guardan en la pestaña "personas" de esta hoja (solo el HASH de la clave, nunca la clave).
// v6: el código de una persona colaboradora es de UN SOLO USO: al abrirlo, su dispositivo canjea una clave propia y el código deja de servir.
// Para actualizar este script: Implementar > Administrar implementaciones > ✏️ > Versión: Nueva versión.
const CLAVE_ADMIN = 'CAMBIA-CLAVE-ADMIN';
const CLAVE_COLAB = 'CAMBIA-CLAVE-COLAB';
const CLAVE_LECTURA = 'CAMBIA-CLAVE-LECTURA';

const VERSION = 6;
const INVITACION_HORAS = 48;      // un código de un solo uso sin estrenar vence a las 48 h
const HOJA_PERSONAS = 'personas';
const MAX_PERSONAS = 60;
const MAX_RECS = 5000;            // registros por petición
const MAX_BODY = 4000000;         // caracteres por petición
const MAX_FALLOS = 20;            // intentos con clave incorrecta antes de pausar
const PAUSA_SEG = 300;            // pausa (y ventana de conteo) en segundos
const ADELANTO_MAX = 10 * 60 * 1000; // una fecha de cambio no puede estar más de 10 min en el futuro

function doGet() { return out({ ok: true, msg: 'Manejo de eventos: sincronización activa', v: VERSION }); }

// Conteo de claves incorrectas en una ventana fija (no se alarga si siguen fallando)
function fallos_(cache) {
  const v = String(cache.get('bad') || '').split('|');
  const n = Number(v[0]) || 0, t = Number(v[1]) || 0;
  if (!n || Date.now() - t > PAUSA_SEG * 1000) return { n: 0, t: Date.now() };
  return { n: n, t: t };
}

// Datos mínimos para la consulta: nombre, mesa y si llegó (nada de contacto ni notas)
function reducir_(t, j) {
  if (t === 'g') return { id: j.id, nombre: j.nombre, titulo: j.titulo || '', mesa: j.mesa || '', llego: !!j.llego, llegoAt: j.llegoAt || null };
  if (t === 't') return { id: j.id, name: j.name, tipo: j.tipo || 'mesa', capacidad: j.capacidad == null ? null : j.capacidad };
  if (t === 'e') return { name: j.name || '', date: j.date || '', hora: j.hora || '', lugar: j.lugar || '' };
  return null;
}

function hash_(k) {
  const b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(k), Utilities.Charset.UTF_8);
  return b.map(x => ('0' + (x & 255).toString(16)).slice(-2)).join('');
}
function claveValida_(k) { return typeof k === 'string' && k.length >= 16 && !/^CAMBIA/i.test(k); }

// Busca una clave personal (por hash). Usa la memoria rápida para no abrir la hoja en cada revisión.
function persona_(cache, key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9]{20,64}$/.test(key)) return null;
  const h = hash_(key);
  const c = cache.get('p_' + h);
  if (c !== null) {
    if (c === '-') return null;
    try { return JSON.parse(c); } catch (err) { /* sigue y relee la hoja */ }
  }
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOJA_PERSONAS);
  let found = null;
  if (sh && sh.getLastRow() > 1) {
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 9).getValues();
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][2]) === h && String(vals[i][5]) === 'activo') {
        const pend = String(vals[i][7] || '') === 'unico' && !String(vals[i][8] || '');
        found = { pid: String(vals[i][0]), n: String(vals[i][1]), r: String(vals[i][3]), e: String(vals[i][4]), c: pend ? 1 : 0 };
        break;
      }
    }
  }
  cache.put('p_' + h, found ? JSON.stringify(found) : '-', found ? 21600 : 300);
  return found;
}

// Canje de un código de un solo uso: el dispositivo manda una clave propia nueva y el código original deja de servir.
function canjear_(req, cache, p) {
  const nk = String(req.dkey || '');
  if (!/^[A-Za-z0-9]{20,64}$/.test(nk) || nk === CLAVE_ADMIN || nk === CLAVE_COLAB || nk === CLAVE_LECTURA) return out({ ok: false, error: 'Clave personal inválida' });
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HOJA_PERSONAS);
    const last = sh ? sh.getLastRow() : 0;
    const vals = last > 1 ? sh.getRange(2, 1, last - 1, 9).getValues() : [];
    vals.forEach(r => { r[7] = String(r[7] || ''); r[8] = String(r[8] || ''); });
    const i = vals.findIndex(r => String(r[0]) === p.pid);
    if (i < 0 || String(vals[i][5]) !== 'activo' || vals[i][7] !== 'unico' || vals[i][8]) return out({ ok: false, error: 'Clave incorrecta' });
    if (Date.now() - (Number(vals[i][6]) || 0) > INVITACION_HORAS * 3600000) return out({ ok: false, error: 'Este código venció. Pide uno nuevo al administrador.' });
    const nh = hash_(nk);
    if (vals.some(r => String(r[2]) === nh)) return out({ ok: false, error: 'Esa clave ya existe' });
    cache.remove('p_' + vals[i][2]);
    vals[i][2] = nh; vals[i][8] = String(Date.now());
    const rg = sh.getRange(2, 1, vals.length, 9);
    rg.setNumberFormat('@'); rg.setValues(vals);
    cache.remove('p_' + nh);
    return out({ ok: true, v: VERSION, role: p.r === 'lectura' ? 'lectura' : 'colab', who: p.n, redeemed: true });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Administración de personas (solo con la clave de administrador)
function personasOp_(req, cache) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(HOJA_PERSONAS);
    if (!sh) {
      sh = ss.insertSheet(HOJA_PERSONAS);
      sh.getRange(1, 1, 1, 9).setValues([['id', 'nombre', 'hash', 'rol', 'evento', 'estado', 'creado', 'uso', 'canjeado']]);
      sh.setFrozenRows(1);
    }
    const last = sh.getLastRow();
    const vals = last > 1 ? sh.getRange(2, 1, last - 1, 9).getValues() : [];
    vals.forEach(r => { r[7] = String(r[7] || ''); r[8] = String(r[8] || ''); });
    const ev = String(req.id);
    const guardar = () => { const r = sh.getRange(2, 1, vals.length, 9); r.setNumberFormat('@'); r.setValues(vals); };
    if (req.op === 'p.list') {
      const list = vals.filter(r => String(r[4]) === ev).map(r => ({
        pid: String(r[0]), n: String(r[1]), r: String(r[3]), estado: String(r[5]), creado: Number(r[6]) || 0,
        uso: String(r[7]), canjeado: Number(r[8]) || 0, vence: String(r[7]) === 'unico' && !r[8] ? (Number(r[6]) || 0) + INVITACION_HORAS * 3600000 : 0,
        visto: Number(cache.get('seen_' + r[0])) || 0
      }));
      return out({ ok: true, v: VERSION, role: 'admin', personas: list });
    }
    if (req.op === 'p.add') {
      const nombre = String(req.nombre || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
      const rolP = req.rol === 'lectura' ? 'lectura' : (req.rol === 'colab' ? 'colab' : '');
      const pk = String(req.pkey || '');
      if (!nombre) return out({ ok: false, error: 'Falta el nombre de la persona' });
      if (!rolP) return out({ ok: false, error: 'Rol inválido' });
      if (!/^[A-Za-z0-9]{20,64}$/.test(pk) || pk === CLAVE_ADMIN || pk === CLAVE_COLAB || pk === CLAVE_LECTURA) return out({ ok: false, error: 'Clave personal inválida' });
      if (vals.length >= MAX_PERSONAS) return out({ ok: false, error: 'Límite de personas alcanzado (' + MAX_PERSONAS + '). Elimina las que ya no uses.' });
      const h = hash_(pk);
      if (vals.some(r => String(r[2]) === h)) return out({ ok: false, error: 'Esa clave ya existe' });
      if (vals.some(r => String(r[4]) === ev && String(r[5]) === 'activo' && String(r[1]).toLowerCase() === nombre.toLowerCase())) return out({ ok: false, error: 'Ya hay una persona activa con ese nombre en este evento' });
      const pid = 'p' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
      vals.push([pid, nombre, h, rolP, ev, 'activo', Date.now(), (req.uso === 'unico' && rolP === 'colab') ? 'unico' : '', '']);
      guardar();
      cache.remove('p_' + h);
      return out({ ok: true, v: VERSION, role: 'admin', pid: pid });
    }
    if (req.op === 'p.reinvite') {
      // Nuevo código de un solo uso para una persona colaboradora (por ejemplo, cambió de celular)
      const pid = String(req.pid || ''), pk = String(req.pkey || '');
      const i = vals.findIndex(r => String(r[0]) === pid && String(r[4]) === ev);
      if (i < 0) return out({ ok: false, error: 'Persona no encontrada' });
      if (String(vals[i][3]) !== 'colab') return out({ ok: false, error: 'Solo para colaboradores' });
      if (!/^[A-Za-z0-9]{20,64}$/.test(pk) || pk === CLAVE_ADMIN || pk === CLAVE_COLAB || pk === CLAVE_LECTURA) return out({ ok: false, error: 'Clave personal inválida' });
      const h = hash_(pk);
      if (vals.some(r => String(r[2]) === h)) return out({ ok: false, error: 'Esa clave ya existe' });
      cache.remove('p_' + vals[i][2]);
      vals[i][2] = h; vals[i][5] = 'activo'; vals[i][6] = Date.now(); vals[i][7] = 'unico'; vals[i][8] = '';
      guardar();
      cache.remove('p_' + h);
      return out({ ok: true, v: VERSION, role: 'admin' });
    }
    if (req.op === 'p.revoke' || req.op === 'p.restore' || req.op === 'p.del') {
      const pid = String(req.pid || '');
      const i = vals.findIndex(r => String(r[0]) === pid && String(r[4]) === ev);
      if (i < 0) return out({ ok: false, error: 'Persona no encontrada' });
      cache.remove('p_' + vals[i][2]);              // el efecto es inmediato
      if (req.op === 'p.del') {
        vals.splice(i, 1);
        sh.getRange(2, 1, vals.length + 1, 9).clearContent();
        if (vals.length) guardar();
      } else {
        vals[i][5] = req.op === 'p.revoke' ? 'revocado' : 'activo';
        guardar();
      }
      return out({ ok: true, v: VERSION, role: 'admin' });
    }
    return out({ ok: false, error: 'Operación desconocida' });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  const cache = CacheService.getScriptCache();
  if (fallos_(cache).n >= MAX_FALLOS) {
    return out({ ok: false, error: 'Servidor en pausa unos minutos por demasiados intentos con clave incorrecta. Reintenta en 5 minutos.' });
  }
  let req;
  try {
    const body = e.postData.contents;
    if (body.length > MAX_BODY) return out({ ok: false, error: 'Petición demasiado grande' });
    req = JSON.parse(body);
  } catch (err) { return out({ ok: false, error: 'Petición inválida' }); }
  if (!req || typeof req !== 'object') return out({ ok: false, error: 'Petición inválida' });

  if (!claveValida_(CLAVE_ADMIN) || !claveValida_(CLAVE_COLAB) || CLAVE_ADMIN === CLAVE_COLAB) {
    return out({ ok: false, error: 'Script sin configurar: pon dos claves distintas de al menos 16 caracteres.' });
  }
  let rol = null;
  if (req.key === CLAVE_ADMIN) rol = 'admin';
  else if (req.key === CLAVE_COLAB) rol = 'colab';
  else if (claveValida_(CLAVE_LECTURA) && CLAVE_LECTURA !== CLAVE_ADMIN && CLAVE_LECTURA !== CLAVE_COLAB && req.key === CLAVE_LECTURA) rol = 'lectura';
  let quien = '';
  if (!rol) {
    const p = persona_(cache, req.key);
    if (p) {
      if (p.e !== '*' && p.e !== String(req.id)) return out({ ok: false, error: 'Esta clave personal no es válida para este evento' });
      rol = p.r === 'lectura' ? 'lectura' : 'colab';
      quien = p.n;
      if (p.c && req.op !== 'p.redeem') return out({ ok: false, error: 'Este código todavía no se ha canjeado. Ábrelo desde la app (Unirme a ese evento).' });
      if (req.op === 'p.redeem') {
        if (!p.c) return out({ ok: false, error: 'Clave incorrecta' });
        if (!req.id || !/^[A-Za-z0-9_\-]{1,64}$/.test(String(req.id))) return out({ ok: false, error: 'Falta el id del evento' });
        return canjear_(req, cache, p);
      }
      cache.put('seen_' + p.pid, String(Date.now()), 21600);
    }
  }
  if (!rol) {
    const f = fallos_(cache);
    cache.put('bad', (f.n + 1) + '|' + f.t, PAUSA_SEG);
    return out({ ok: false, error: 'Clave incorrecta' });
  }
  if (!req.id || !/^[A-Za-z0-9_\-]{1,64}$/.test(String(req.id))) return out({ ok: false, error: 'Falta el id del evento' });
  if (req.op) {
    if (rol !== 'admin') return out({ ok: false, error: 'Solo el administrador puede gestionar personas' });
    return personasOp_(req, cache);
  }
  const name = 'sync_' + String(req.id);
  // SOLO LECTURA: el servidor ignora cualquier escritura que llegue con esta clave
  const recsIn = rol === 'lectura' ? [] : (Array.isArray(req.recs) ? req.recs : []);
  if (recsIn.length > MAX_RECS) return out({ ok: false, error: 'Demasiados registros en una sola petición' });

  // RUTA RÁPIDA: si el cliente no envía cambios y en la memoria rápida consta que no hay nada
  // más nuevo que su cursor, responde sin abrir la hoja ni tomar el candado (gasta muy poco tiempo).
  const since0 = Number(req.since) || 0;
  if (since0 > 0 && !recsIn.length) {
    const lc = cache.get('lc_' + name);
    if (lc !== null && Number(lc) <= since0) {
      const fr = { ok: true, v: VERSION, role: rol, now: since0, recs: [] };
      if (quien) fr.who = quien;
      return out(fr);
    }
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, 9).setValues([['tipo', 'id', 'actualizado', 'eliminado', 'srv', 'json', 'nombre', 'mesa', 'llegó']]);
      sh.setFrozenRows(1);
    }
    const now = Date.now();
    const last = sh.getLastRow();
    const values = last > 1 ? sh.getRange(2, 1, last - 1, 9).getValues() : [];
    const index = {};
    values.forEach((r, i) => { index[r[0] + ':' + r[1]] = i; });

    const written = {};
    const forced = [];
    const denied = [];
    recsIn.forEach(r => {
      // Validación: tipo e id conocidos, fecha numérica y no futura
      if (!r || typeof r !== 'object') return;
      if (['g', 't', 'e', 'l'].indexOf(r.t) < 0) return;
      const rid = String(r.id == null ? '' : r.id);
      if (!/^[A-Za-z0-9_\-]{1,64}$/.test(rid)) return;
      let u = Number(r.u);
      if (!isFinite(u) || u <= 0) return;
      u = Math.min(u, now + ADELANTO_MAX);
      const key = r.t + ':' + rid;
      const i = index[key];
      // Con clave personal, el servidor pone el nombre real en el historial (el dispositivo no puede inventarlo)
      if (quien && r.t === 'l' && r.j && typeof r.j === 'object') r.j.who = quien.slice(0, 30);

      // ROL REAL: la clave de colaborador no puede eliminar. El servidor conserva el registro y se lo devuelve.
      if (r.d && rol !== 'admin') {
        denied.push(key);
        if (i !== undefined) forced.push(key);
        return;
      }
      if (i === undefined || u > Number(values[i][2])) {
        let json = '', nombre = '', mesa = '', llego = '';
        if (!r.d) {
          if (!r.j || typeof r.j !== 'object') return;
          json = JSON.stringify(r.j);
          if (json.length > 5000) return;
          nombre = String(r.j.nombre || r.j.name || '').slice(0, 120);
          mesa = String(r.j.mesa || '').slice(0, 60);
          llego = r.j.llego ? 'sí' : '';
        }
        const row = [r.t, rid, u, r.d ? 1 : 0, now, json, nombre, mesa, llego];
        if (i === undefined) { values.push(row); index[key] = values.length - 1; }
        else values[i] = row;
        written[key] = true;
      } else {
        forced.push(key); // el servidor tiene algo más nuevo: se lo devolvemos al cliente
      }
    });
    let lastChange = 0;
    if (Object.keys(written).length) {
      const rango = sh.getRange(2, 1, values.length, 9);
      rango.setNumberFormat('@'); // todo como TEXTO: un nombre como "=1+1" NO se vuelve fórmula
      rango.setValues(values);
      lastChange = now;
    } else {
      values.forEach(r => { if (Number(r[4]) > lastChange) lastChange = Number(r[4]); });
    }
    cache.put('lc_' + name, String(lastChange), 21600); // 6 h

    const since = Number(req.since) || 0;
    const recs = [];
    values.forEach(r => {
      const key = r[0] + ':' + r[1];
      if (written[key]) return;
      if (Number(r[4]) > since || forced.indexOf(key) > -1) {
        let j = null;
        try { j = r[5] ? JSON.parse(r[5]) : null; } catch (err) { j = null; }
        if (rol === 'lectura') {
          if (r[0] === 'l') return;               // el historial no se entrega
          if (j) j = reducir_(r[0], j);           // solo lo imprescindible para consultar
        }
        recs.push({ t: r[0], id: String(r[1]), u: Number(r[2]), d: Number(r[3]) ? 1 : 0, j: j });
      }
    });
    const resp = { ok: true, v: VERSION, role: rol, now: now, recs: recs };
    if (quien) resp.who = quien;
    if (denied.length) resp.denied = denied;
    return out(resp);
  } catch (err) {
    return out({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
