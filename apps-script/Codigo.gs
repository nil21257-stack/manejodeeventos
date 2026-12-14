// Manejo de eventos — servidor de sincronización (Google Apps Script)
// 1) Cambia CLAVE por una palabra secreta tuya.  2) Implementar > Nueva implementación > Aplicación web
//    Ejecutar como: Yo  |  Quién tiene acceso: Cualquier persona.  3) Copia la URL (termina en /exec).
const CLAVE = 'CAMBIA-ESTA-CLAVE';

function doGet() { return out({ ok: true, msg: 'Manejo de eventos: sincronización activa' }); }

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'Petición inválida' }); }
  if (req.key !== CLAVE) return out({ ok: false, error: 'Clave incorrecta' });
  if (!req.id) return out({ ok: false, error: 'Falta el id del evento' });
  const name = 'sync_' + String(req.id).replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 60);

  // RUTA RÁPIDA: si el cliente no envía cambios y en la memoria rápida consta que no hay nada
  // más nuevo que su cursor, responde sin abrir la hoja ni tomar el candado (gasta muy poco tiempo).
  const cache = CacheService.getScriptCache();
  const since0 = Number(req.since) || 0;
  if (since0 > 0 && !(req.recs && req.recs.length)) {
    const lc = cache.get('lc_' + name);
    if (lc !== null && Number(lc) <= since0) return out({ ok: true, now: since0, recs: [] });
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
    (req.recs || []).forEach(r => {
      const key = r.t + ':' + r.id;
      const i = index[key];
      if (i === undefined || Number(r.u) > Number(values[i][2])) {
        const j = r.d ? '' : JSON.stringify(r.j);
        const row = [r.t, r.id, Number(r.u), r.d ? 1 : 0, now, j,
          r.j && r.j.nombre ? r.j.nombre : (r.j && r.j.name ? r.j.name : ''),
          r.j && r.j.mesa ? r.j.mesa : '', r.j && r.j.llego ? 'sí' : ''];
        if (i === undefined) { values.push(row); index[key] = values.length - 1; }
        else values[i] = row;
        written[key] = true;
      } else {
        forced.push(key); // el servidor tiene algo más nuevo: se lo devolvemos al cliente
      }
    });
    let lastChange = 0;
    if (Object.keys(written).length) {
      sh.getRange(2, 1, values.length, 9).setValues(values);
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
        recs.push({ t: r[0], id: String(r[1]), u: Number(r[2]), d: Number(r[3]) ? 1 : 0, j: r[5] ? JSON.parse(r[5]) : null });
      }
    });
    return out({ ok: true, now: now, recs: recs });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
