// ver.js — Página de consulta de SOLO LECTURA. Nunca envía cambios: solo pide los datos al script con la clave de lectura.
(function () {
  const $ = s => document.querySelector(s);
  const LS = 'eventos_ver_code';
  let cfg = null, since = 0, ev = {}, filter = 'todos', q = '', lastOk = 0, timer = null, busy = false, dead = false;
  const guests = new Map(), tables = new Map();

  const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const b64urlDecode = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return decodeURIComponent(escape(atob(s))); };

  function parse(text) {
    try {
      const sh = String(text || '').match(/V1\.([A-Za-z0-9_\-]+)\.([A-Za-z0-9]+)\.([A-Za-z0-9_\-]+)/);
      if (sh) {
        const o = { u: 'https://script.google.com/macros/s/' + sh[1] + '/exec', k: sh[2], i: sh[3] };
        if (!Safe.validScriptUrl(o.u) || !Safe.strongKey(o.k) || !Safe.id(o.i)) return null;
        return { u: o.u, k: o.k, i: o.i, n: '', raw: 'V1.' + sh[1] + '.' + sh[2] + '.' + sh[3] };
      }
      const m = String(text || '').match(/EVR\.([A-Za-z0-9_\-]+)/);
      if (!m) return null;
      const o = JSON.parse(b64urlDecode(m[1]));
      if (!o || !Safe.validScriptUrl(o.u) || !Safe.strongKey(o.k) || !Safe.id(o.i)) return null;
      return { u: o.u, k: o.k, i: o.i, n: Safe.text(o.n, 100), raw: 'EVR.' + m[1] };
    } catch (e) { return null; }
  }

  function showBanner(msg) { const b = $('#banner'); b.textContent = msg || ''; b.classList.toggle('hidden', !msg); }

  function apply(recs) {
    (recs || []).forEach(r => {
      if (!r || typeof r !== 'object') return;
      if (r.t === 'e' && r.j) {
        ev = { name: Safe.text(r.j.name, 100), date: Safe.text(r.j.date, 12), hora: Safe.text(r.j.hora, 8), lugar: Safe.text(r.j.lugar, 120) };
        return;
      }
      if (r.t !== 'g' && r.t !== 't') return;
      const id = Safe.id(r.id); if (!id) return;
      const map = r.t === 'g' ? guests : tables;
      if (r.d) { map.delete(id); return; }
      const j = r.j; if (!j || typeof j !== 'object') return;
      if (r.t === 'g') {
        const nombre = Safe.text(j.nombre, 120); if (!nombre) return;
        guests.set(id, { id, nombre, titulo: Safe.text(j.titulo, 30), mesa: Safe.text(j.mesa, 60), llego: !!j.llego });
      } else {
        const name = Safe.text(j.name, 60); if (!name) return;
        tables.set(id, { id, name });
      }
    });
  }

  async function pull() {
    if (busy || !cfg || dead) return;
    busy = true;
    try {
      const resp = await fetch(cfg.u, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: cfg.k, id: cfg.i, since, recs: [] }) });
      const j = await resp.json();
      if (!j.ok) throw new Error(j.error || 'Respuesta inválida');
      if (j.role !== 'lectura') { dead = true; showBanner('Este enlace no es de solo lectura. Pide uno nuevo al organizador.'); return; }
      apply(j.recs);
      if (isFinite(Number(j.now))) since = Number(j.now);
      lastOk = Date.now();
      showBanner('');
      render();
    } catch (e) {
      const msg = String(e.message || e);
      if (/Clave incorrecta/i.test(msg)) { dead = true; showBanner('Este enlace ya no es válido. Pide uno nuevo al organizador.'); }
      else if (/pausa/i.test(msg)) showBanner('El servidor está en pausa unos minutos. Se reintentará solo.');
      else showBanner(lastOk ? 'No se pudo actualizar; se muestran los últimos datos.' : 'No se pudo conectar. Revisa tu internet.');
      renderUpdated();
    } finally { busy = false; }
  }

  function render() {
    const total = guests.size;
    let llegaron = 0; guests.forEach(g => { if (g.llego) llegaron++; });
    $('#evName').textContent = ev.name || cfg.n || 'Evento';
    document.title = (ev.name || cfg.n || 'Evento') + ' · llegadas';
    const meta = [];
    if (ev.date) { const d = new Date(ev.date + 'T00:00'); if (!isNaN(d)) meta.push(d.toLocaleDateString('es-DO', { weekday: 'long', day: 'numeric', month: 'long' })); }
    if (ev.hora) meta.push(ev.hora);
    if (ev.lugar) meta.push(ev.lugar);
    $('#evMeta').textContent = meta.join(' · ');
    $('#nl').textContent = llegaron; $('#nt').textContent = total;
    $('#tl').textContent = llegaron; $('#tf').textContent = total - llegaron; $('#tm').textContent = tables.size;
    $('#barFill').style.width = (total ? Math.round(llegaron * 100 / total) : 0) + '%';

    const nq = norm(q.trim());
    const rows = Array.from(guests.values())
      .filter(g => (filter === 'todos' || (filter === 'si' && g.llego) || (filter === 'no' && !g.llego)) && (!nq || norm(g.nombre).includes(nq) || norm(g.mesa).includes(nq)))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    const list = $('#list'); list.innerHTML = '';
    rows.slice(0, 300).forEach(g => {
      const li = document.createElement('li'); li.className = 'row' + (g.llego ? ' in' : '');
      const dot = document.createElement('div'); dot.className = 'dot'; dot.textContent = g.llego ? '✓' : '…';
      const who = document.createElement('div'); who.className = 'who';
      const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = g.titulo ? g.titulo + ' ' + g.nombre : g.nombre;
      const sub = document.createElement('div'); sub.className = 'sub'; sub.textContent = (g.mesa || 'Sin mesa asignada') + (g.llego ? ' · llegó' : ' · aún no llega');
      who.appendChild(nm); who.appendChild(sub); li.appendChild(dot); li.appendChild(who); list.appendChild(li);
    });
    if (!rows.length) { const li = document.createElement('li'); li.className = 'muted'; li.style.padding = '16px 0'; li.textContent = total ? 'No hay invitados con ese filtro.' : 'Todavía no hay invitados.'; list.appendChild(li); }
    const more = $('#more'); more.classList.toggle('hidden', rows.length <= 300);
    more.textContent = rows.length > 300 ? 'Mostrando 300 de ' + rows.length + '. Usa el buscador para encontrar a alguien.' : '';
    renderUpdated();
  }

  function renderUpdated() {
    const el = $('#upd');
    if (!lastOk) { el.textContent = 'Cargando…'; return; }
    const s = Math.max(0, Math.round((Date.now() - lastOk) / 1000));
    el.textContent = 'Actualizado ' + (s < 5 ? 'ahora' : s < 60 ? 'hace ' + s + ' s' : 'hace ' + Math.round(s / 60) + ' min');
  }

  function start(c) {
    cfg = c; dead = false; since = 0; lastOk = 0; guests.clear(); tables.clear(); ev = {};
    $('#setup').classList.add('hidden'); $('#app').classList.remove('hidden');
    $('#evName').textContent = c.n || 'Evento'; render();
    pull();
    clearInterval(timer);
    timer = setInterval(() => { renderUpdated(); }, 5000);
    clearTimeout(start._t);
    const tick = () => { if (!document.hidden) pull(); start._t = setTimeout(tick, 20000); };
    start._t = setTimeout(tick, 20000);
  }

  function showSetup(err) {
    clearInterval(timer); clearTimeout(start._t);
    $('#app').classList.add('hidden'); $('#setup').classList.remove('hidden');
    const e = $('#setupErr'); e.textContent = err || ''; e.classList.toggle('hidden', !err);
  }

  $('#btnOpen').addEventListener('click', () => {
    const c = parse($('#codeInput').value);
    if (!c) { showSetup('Ese enlace no es válido. Pídele uno nuevo al organizador.'); return; }
    try { localStorage.setItem(LS, c.raw); } catch (e) {}
    start(c);
  });
  $('#search').addEventListener('input', e => { q = e.target.value; render(); });
  $('#chips').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    filter = b.dataset.f;
    document.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
    render();
  });
  $('#btnRefresh').addEventListener('click', () => { showBanner(''); pull(); });
  $('#btnExit').addEventListener('click', () => { try { localStorage.removeItem(LS); } catch (e) {} guests.clear(); tables.clear(); cfg = null; showSetup(''); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
  window.addEventListener('online', () => pull());

  // Arranque: el código viaja en el # del enlace (no se envía a ningún servidor); se guarda en este navegador para poder reabrir.
  let c = parse(location.hash.slice(1));
  if (c) { try { localStorage.setItem(LS, c.raw); } catch (e) {} history.replaceState(null, '', location.pathname + location.search); }
  else { let saved = null; try { saved = localStorage.getItem(LS); } catch (e) {} c = parse(saved); }
  if (c) start(c); else showSetup(location.hash ? 'Ese enlace no es válido. Pídele uno nuevo al organizador.' : '');
})();
