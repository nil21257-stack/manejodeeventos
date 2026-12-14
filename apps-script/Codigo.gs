/** @OnlyCurrentDoc */
// Manejo de eventos — servidor de sincronización (Google Apps Script) · versión 4
// 1) Reemplaza las TRES claves de abajo por las que genera la app (botón "Generar claves" → "Copiar las líneas de claves").
//    Cada clave debe tener al menos 16 caracteres. La de colaborador NO puede eliminar nada.
//    La de lectura (opcional) solo puede VER: nombre, mesa y si llegó (sin teléfonos, correos, notas ni historial).
// 2) Implementar > Nueva implementación > Aplicación web.  Ejecutar como: Yo  |  Quién tiene acceso: Cualquier persona.
// 3) Copia la URL (termina en /exec) y pégala en la app.
// Para actualizar este script: Implementar > Administrar implementaciones > ✏️ > Versión: Nueva versión.
const CLAVE_ADMIN = 'CAMBIA-CLAVE-ADMIN';
const CLAVE_COLAB = 'CAMBIA-CLAVE-COLAB';
const CLAVE_LECTURA = 'CAMBIA-CLAVE-LECTURA';

const VERSION = 4;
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

function claveValida_(k) { return typeof k === 'string' && k.length >= 16 && !/^CAMBIA/i.test(k); }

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
  if (!rol) {
    const f = fallos_(cache);
    cache.put('bad', (f.n + 1) + '|' + f.t, PAUSA_SEG);
    return out({ ok: false, error: 'Clave incorrecta' });
  }
  if (!req.id || !/^[A-Za-z0-9_\-]{1,64}$/.test(String(req.id))) return out({ ok: false, error: 'Falta el id del evento' });
  const name = 'sync_' + String(req.id);
  // SOLO LECTURA: el servidor ignora cualquier escritura que llegue con esta clave
  const recsIn = rol === 'lectura' ? [] : (Array.isArray(req.recs) ? req.recs : []);
  if (recsIn.length > MAX_RECS) return out({ ok: false, error: 'Demasiados registros en una sola petición' });

  // RUTA RÁPIDA: si el cliente no envía cambios y en la memoria rápida consta que no hay nada
  // más nuevo que su cursor, responde sin abrir la hoja ni tomar el candado (gasta muy poco tiempo).
  const since0 = Number(req.since) || 0;
  if (since0 > 0 && !recsIn.length) {
    const lc = cache.get('lc_' + name);
    if (lc !== null && Number(lc) <= since0) return out({ ok: true, v: VERSION, role: rol, now: since0, recs: [] });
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
