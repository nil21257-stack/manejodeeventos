// extras.js — contador de llegadas, estadísticas, plano del salón, respaldo, manual y PDFs de letreros/tarjetas.
// Se carga después de app.js y usa window.AppUI (toast, renderAll, openTableDetail, ...).

window.Extras = (() => {
  const $ = s => document.querySelector(s);
  const natural = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' });
  const UI = () => window.AppUI || {};
  const toast = m => (UI().toast ? UI().toast(m) : alert(m));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  // =============== Contador de llegadas ===============
  function renderProgress() {
    const total = DB.guests.length;
    const llegaron = DB.guests.filter(g => g.llego).length;
    const pct = total ? Math.round(llegaron * 100 / total) : 0;
    $('#progText').textContent = `${llegaron} / ${total} llegaron · ${pct} %`;
    $('#progFill').style.width = pct + '%';
  }

  // =============== Avisos (respaldo + sincronización) ===============
  const BK_KEY = () => 'eventos_pwa_lastbackup_' + DB.activeEventId;
  let bannerDismissed = false;

  function lastBackup() {
    try { return Number(localStorage.getItem(BK_KEY())) || 0; } catch (e) { return 0; }
  }
  function markBackup() {
    try { localStorage.setItem(BK_KEY(), String(Date.now())); } catch (e) {}
  }
  function ago(ts) {
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return 'hace un momento';
    if (m < 60) return `hace ${m} min`;
    const h = Math.round(m / 60);
    if (h < 48) return `hace ${h} h`;
    return `hace ${Math.round(h / 24)} días`;
  }

  function backupDue() {
    if (!DB.guests.length) return false;
    const last = lastBackup();
    let limit = 7 * 24 * 3600 * 1000;
    const d = DB.event.date ? new Date(DB.event.date + 'T00:00') : null;
    if (d) {
      const days = (d - Date.now()) / 86400000;
      if (days <= 3 && days >= -1) limit = 12 * 3600 * 1000; // cerca del evento: respaldo más seguido
    }
    return !last || Date.now() - last > limit;
  }

  function renderBanners() {
    const b = $('#alertBanner');
    if (!b) return;
    b.innerHTML = '';
    b.className = 'alert-banner hidden';
    const cfg = typeof Sync !== 'undefined' ? Sync.cfg() : null;
    if (cfg && Sync.downSince && Date.now() - Sync.downSince > 5 * 60000) {
      const mins = Math.round((Date.now() - Sync.downSince) / 60000);
      const n = Sync.pendingCount();
      b.className = 'alert-banner danger';
      b.appendChild(el('span', '', `⚠ Sin sincronizar desde hace ${mins} min${n ? ` · ${n} cambio(s) por subir` : ''}. Se subirán al reconectar.`));
      const btn = el('button', 'link-btn', 'Reintentar');
      btn.addEventListener('click', () => Sync.syncNow());
      b.appendChild(btn);
      return;
    }
    if (!bannerDismissed && backupDue()) {
      b.className = 'alert-banner';
      const last = lastBackup();
      b.appendChild(el('span', '', last ? `💾 Último respaldo ${ago(last)}.` : '💾 Aún no has hecho un respaldo de este evento.'));
      const btn = el('button', 'link-btn', 'Descargar');
      btn.addEventListener('click', () => $('#btnExportBackup').click());
      const x = el('button', 'link-btn', '✕');
      x.setAttribute('aria-label', 'Ocultar');
      x.addEventListener('click', () => { bannerDismissed = true; renderBanners(); });
      b.appendChild(btn); b.appendChild(x);
    }
  }

  function renderBackupInfo() {
    const last = lastBackup();
    $('#backupInfo').textContent = last ? `Último respaldo: ${ago(last)}.` : 'Aún no has hecho un respaldo de este evento.';
  }

  // =============== Estadísticas ===============
  function bar(pct, cls) {
    const w = el('div', 'st-bar');
    const f = el('div', 'st-fill' + (cls ? ' ' + cls : ''));
    f.style.width = Math.max(0, Math.min(100, pct)) + '%';
    w.appendChild(f);
    return w;
  }
  function section(title) { return el('h4', 'st-title', title); }

  function renderStats() {
    const body = $('#statsBody');
    body.innerHTML = '';
    const gs = DB.guests;
    const total = gs.length;
    const llegaron = gs.filter(g => g.llego).length;
    const conf = gs.filter(g => g.confirmado === 'si').length;
    const sinMesa = gs.filter(g => !g.mesa).length;

    const grid = el('div', 'st-grid');
    [[total, 'invitados'], [`${llegaron} (${total ? Math.round(llegaron * 100 / total) : 0}%)`, 'llegaron'], [total - llegaron, 'faltan'],
     [conf, 'confirmados'], [total - conf, 'sin confirmar'], [sinMesa, 'sin mesa/fila']].forEach(([v, l]) => {
      const c = el('div', 'st-cell'); c.appendChild(el('strong', '', String(v))); c.appendChild(el('span', '', l)); grid.appendChild(c);
    });
    body.appendChild(grid);

    // Llegadas por hora
    body.appendChild(section('Llegadas por hora'));
    const buckets = {};
    gs.filter(g => g.llego && g.llegoAt).forEach(g => {
      const d = new Date(g.llegoAt);
      const k = `${d.toLocaleDateString('es-DO', { day: 'numeric', month: 'short' })} ${String(d.getHours()).padStart(2, '0')}:00`;
      buckets[k] = (buckets[k] || 0) + 1;
    });
    const keys = Object.keys(buckets);
    if (!keys.length) body.appendChild(el('p', 'hint', 'Aún sin datos: la hora de llegada se registra a partir de esta versión.'));
    else {
      const max = Math.max(...keys.map(k => buckets[k]));
      keys.forEach(k => {
        const r = el('div', 'st-row'); r.appendChild(el('span', 'st-lbl', k)); r.appendChild(bar(buckets[k] * 100 / max)); r.appendChild(el('span', 'st-num', String(buckets[k]))); body.appendChild(r);
      });
    }

    // Por categoría
    const cats = {};
    gs.forEach(g => { const c = (g.categoria || '').trim(); if (!c) return; cats[c] = cats[c] || { t: 0, l: 0 }; cats[c].t++; if (g.llego) cats[c].l++; });
    const catKeys = Object.keys(cats).sort(natural);
    if (catKeys.length) {
      body.appendChild(section('Por categoría'));
      catKeys.forEach(c => {
        const r = el('div', 'st-row'); r.appendChild(el('span', 'st-lbl', c)); r.appendChild(bar(cats[c].l * 100 / cats[c].t, 'ok')); r.appendChild(el('span', 'st-num', `${cats[c].l}/${cats[c].t}`)); body.appendChild(r);
      });
    }

    // Por mesa
    const tables = DB.tables.slice().sort((a, b) => natural(a.name, b.name));
    if (tables.length) {
      body.appendChild(section('Llegadas por mesa/fila'));
      tables.forEach(t => {
        const g = DB.guestsInTable(t.name); const l = g.filter(x => x.llego).length;
        const r = el('div', 'st-row'); r.appendChild(el('span', 'st-lbl', t.name)); r.appendChild(bar(g.length ? l * 100 / g.length : 0, 'ok')); r.appendChild(el('span', 'st-num', `${l}/${g.length}`)); body.appendChild(r);
      });
      const libres = tables.filter(t => t.capacidad != null && DB.guestsInTable(t.name).length < t.capacidad);
      body.appendChild(section('Mesas/filas con lugares libres'));
      if (!libres.length) body.appendChild(el('p', 'hint', 'No hay mesas/filas con capacidad definida y lugares libres.'));
      libres.forEach(t => {
        const n = DB.guestsInTable(t.name).length;
        body.appendChild(el('div', 'st-line', `${t.name}: ${n}/${t.capacidad} (${t.capacidad - n} libre${t.capacidad - n === 1 ? '' : 's'})`));
      });
    }

    // Quién falta
    const falta = gs.filter(g => !g.llego).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    const det = el('details', 'st-details');
    det.appendChild(el('summary', '', `Quién falta por llegar (${falta.length})`));
    falta.forEach(g => det.appendChild(el('div', 'st-line', `${g.nombre}${g.mesa ? ' — ' + g.mesa : ''}`)));
    body.appendChild(det);
  }

  // =============== Plano del salón ===============
  let salonMode = false;   // false = tarjetas, true = salón
  let arrange = false;
  const BASE_D = 0.24;   // diámetro de una mesa al 100 % (fracción del ancho del salón)
  const scaleKey = () => 'eventos_pwa_salon_scale_' + DB.activeEventId;
  function salonScale() {
    let v = 100;
    try { v = Number(localStorage.getItem(scaleKey())) || 100; } catch (e) {}
    return Math.min(120, Math.max(40, v)) / 100;
  }
  // Acomodo automático: cuántas mesas caben por fila depende del tamaño elegido
  function gridFor(D, hasFila) {
    const unit = D * (hasFila ? 1.275 : 1.18);
    const cols = Math.max(1, Math.floor(1 / unit));
    return { cols, cellH: D * 1.5 };
  }
  function defaultPos(i, g) { return { x: ((i % g.cols) + 0.5) / g.cols, y: (Math.floor(i / g.cols) + 0.5) * g.cellH }; }

  function renderSalon() {
    $('#tablesFloor').classList.toggle('hidden', salonMode);
    $('#salonView').classList.toggle('hidden', !salonMode);
    $('#segCards').classList.toggle('active', !salonMode);
    $('#segSalon').classList.toggle('active', salonMode);
    if (!salonMode) return;
    const wrap = $('#salonWrap');
    const W = wrap.clientWidth || 340;
    const sc = salonScale();
    const D = BASE_D * sc;
    const dpx = D * W;                       // diámetro real en píxeles
    const tables = DB.tables.slice().sort((a, b) => natural(a.name, b.name));
    const g = gridFor(D, tables.some(t => t.tipo === 'fila'));
    $('#salonScale').value = String(Math.round(sc * 100));
    $('#salonScaleVal').textContent = Math.round(sc * 100) + '%';
    wrap.style.setProperty('--chair', Math.max(5, Math.min(9, dpx / 9)) + 'px');
    wrap.innerHTML = '';
    wrap.classList.toggle('arranging', arrange);
    $('#btnSalonArrange').textContent = arrange ? '✔ Listo' : '✋ Acomodar mesas';
    $('#btnSalonReset').classList.toggle('hidden', !(arrange || tables.some(t => t.x != null && t.y != null)));
    let maxY = 0;
    tables.forEach((t, i) => {
      const pos = (t.x != null && t.y != null) ? { x: t.x, y: t.y } : defaultPos(i, g);
      maxY = Math.max(maxY, pos.y);
      const gs = DB.guestsInTable(t.name);
      const occ = gs.length;
      const arrived = gs.filter(g => g.llego).length;
      const cap = t.capacidad != null ? t.capacidad : null;
      const state = occ === 0 ? 'empty' : (cap != null && occ > cap) ? 'over' : (cap != null && occ === cap) ? 'full' : 'partial';
      const isFila = t.tipo === 'fila';
      const node = el('div', `salon-table ${state}${isFila ? ' fila' : ''}`);
      node.dataset.id = t.id;
      const w = isFila ? D * 1.25 : D;
      node.style.width = (w * 100) + '%';
      node.style.left = (pos.x * 100) + '%';
      node.style.top = (pos.y * W) + 'px';
      if (isFila) node.style.height = (D * 0.62 * W) + 'px'; else node.style.aspectRatio = '1';
      // Mesas pequeñas: textos más chicos o solo el número (el detalle se ve al tocarla)
      const tiny = !isFila && dpx < 56, small = !isFila && dpx < 80;
      if (tiny) node.classList.add('tiny'); else if (small) node.classList.add('small');
      const m = String(t.name).match(/\d+/);
      node.appendChild(el('div', 'st-name', tiny ? (m ? m[0] : String(t.name).slice(0, 3)) : t.name));
      node.appendChild(el('div', 'st-occ', cap != null ? `${occ}/${cap}` : `${occ}`));
      if (arrived && !small) node.appendChild(el('div', 'st-arr', `✓${arrived}`));
      node.title = `${t.name}: ${occ}${cap != null ? '/' + cap : ''}${arrived ? ' · llegaron ' + arrived : ''}`;
      if (!isFila) {
        const n = Math.min(cap != null ? cap : occ, 16);
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2 - Math.PI / 2;
          const chair = el('i', 'chair' + (k < occ ? ' on' : ''));
          chair.style.left = (50 + 56 * Math.cos(a)) + '%';
          chair.style.top = (50 + 56 * Math.sin(a)) + '%';
          node.appendChild(chair);
        }
      }
      wrap.appendChild(node);
      attachInteraction(node, t, W, D);
    });
    wrap.style.height = Math.max((maxY + g.cellH * 0.6) * W, 200) + 'px';
  }

  function attachInteraction(node, t, W, D) {
    let startX = 0, startY = 0, moved = false, dragging = false, baseL = 0, baseT = 0;
    node.addEventListener('pointerdown', e => {
      if (!arrange) return;
      dragging = true; moved = false;
      startX = e.clientX; startY = e.clientY;
      baseL = node.offsetLeft; baseT = node.offsetTop;
      node.setPointerCapture(e.pointerId);
      node.classList.add('dragging');
      e.preventDefault();
    });
    node.addEventListener('pointermove', e => {
      if (!dragging) return;
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      node.style.left = (baseL + dx) + 'px';
      node.style.top = (baseT + dy) + 'px';
    });
    const end = e => {
      if (!dragging) return;
      dragging = false;
      node.classList.remove('dragging');
      if (moved) {
        const lo = Math.min(0.08, D * 0.5);
        const x = Math.min(1 - lo, Math.max(lo, node.offsetLeft / W));
        const y = Math.max(D * 0.5, node.offsetTop / W);
        DB.setTablePos(t.id, x, y);
        renderSalon();
      }
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
    node.addEventListener('click', () => {
      if (arrange) return;
      if (UI().openTableDetail) UI().openTableDetail(t.id);
    });
  }

  // =============== PDF: letreros y tarjetas ===============
  async function getPdf(orientation) {
    await UI().loadScriptOnce('vendor/jspdf.umd.min.js', () => window.jspdf && window.jspdf.jsPDF);
    return new window.jspdf.jsPDF({ unit: 'pt', format: 'a4', orientation });
  }
  function fitText(doc, text, maxW, maxSize, minSize) {
    let size = maxSize;
    doc.setFontSize(size);
    while (doc.getTextWidth(text) > maxW && size > minSize) { size -= 1; doc.setFontSize(size); }
    return size;
  }
  function slug(s) { return (s || 'evento').toLowerCase().replace(/[^a-z0-9áéíóúñ]+/gi, '-').replace(/^-|-$/g, ''); }

  async function makeSigns() {
    $('#modalShareOptions').classList.add('hidden');
    const tables = DB.tables.slice().sort((a, b) => natural(a.name, b.name));
    if (!tables.length) { toast('No hay mesas/filas para imprimir'); return; }
    toast('Generando letreros…');
    try {
      const doc = await getPdf('landscape');
      const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
      tables.forEach((t, i) => {
        if (i) doc.addPage('a4', 'landscape');
        doc.setDrawColor(201, 161, 90); doc.setLineWidth(4); doc.rect(28, 28, W - 56, H - 56);
        doc.setLineWidth(1); doc.rect(40, 40, W - 80, H - 80);
        doc.setFont('helvetica', 'normal'); doc.setTextColor(120, 100, 60);
        fitText(doc, DB.event.name || '', W - 160, 22, 12);
        doc.text(DB.event.name || '', W / 2, 90, { align: 'center' });
        doc.setFont('helvetica', 'bold'); doc.setTextColor(30, 40, 35);
        const label = t.name.toUpperCase();
        fitText(doc, label, W - 140, 130, 40);
        doc.text(label, W / 2, H / 2 + 30, { align: 'center' });
        if (t.etiqueta) {
          doc.setFont('helvetica', 'normal'); doc.setTextColor(90, 90, 90);
          fitText(doc, t.etiqueta, W - 160, 30, 14);
          doc.text(t.etiqueta, W / 2, H / 2 + 80, { align: 'center' });
        }
      });
      const blob = doc.output('blob');
      await UI().shareOrDownloadFile(blob, `letreros-${slug(DB.event.name)}.pdf`, 'PDF de letreros');
    } catch (e) { console.error(e); toast('No se pudo generar el PDF de letreros'); }
  }

  async function makeCards() {
    $('#modalShareOptions').classList.add('hidden');
    const gs = DB.guests.slice().sort((a, b) => natural(a.mesa || '~', b.mesa || '~') || a.nombre.localeCompare(b.nombre, 'es'));
    if (!gs.length) { toast('No hay invitados para imprimir'); return; }
    toast('Generando tarjetas…');
    try {
      const doc = await getPdf('portrait');
      const PW = doc.internal.pageSize.getWidth(), PH = doc.internal.pageSize.getHeight();
      const M = 36, cols = 2, rows = 5;
      const cw = (PW - M * 2) / cols, ch = (PH - M * 2) / rows;
      gs.forEach((g, i) => {
        const pos = i % (cols * rows);
        if (i && pos === 0) doc.addPage('a4', 'portrait');
        const x = M + (pos % cols) * cw, y = M + Math.floor(pos / cols) * ch;
        doc.setDrawColor(170, 170, 170); doc.setLineWidth(0.6);
        doc.setLineDashPattern([4, 3], 0); doc.rect(x, y, cw, ch); doc.setLineDashPattern([], 0);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(150, 120, 60);
        doc.text((DB.event.name || '').slice(0, 48), x + cw / 2, y + 22, { align: 'center' });
        const nombre = (g.titulo ? g.titulo + ' ' : '') + g.nombre;
        doc.setFont('helvetica', 'bold'); doc.setTextColor(25, 35, 30);
        const size = fitText(doc, nombre, cw - 28, 22, 12);
        let lines = [nombre];
        if (doc.getTextWidth(nombre) > cw - 28) lines = doc.splitTextToSize(nombre, cw - 28).slice(0, 2);
        doc.setFontSize(size);
        const lh = size * 1.15;
        const y0 = y + ch / 2 - ((lines.length - 1) * lh) / 2;
        lines.forEach((ln, k) => doc.text(ln, x + cw / 2, y0 + k * lh, { align: 'center' }));
        doc.setFont('helvetica', 'normal'); doc.setFontSize(12); doc.setTextColor(60, 60, 60);
        const place = g.mesa ? (g.asiento ? `${g.mesa} · Asiento ${g.asiento}` : g.mesa) : 'Mesa por asignar';
        doc.text(place, x + cw / 2, y + ch - 24, { align: 'center' });
      });
      const blob = doc.output('blob');
      await UI().shareOrDownloadFile(blob, `tarjetas-${slug(DB.event.name)}.pdf`, 'PDF de tarjetas');
    } catch (e) { console.error(e); toast('No se pudo generar el PDF de tarjetas'); }
  }

  // =============== Manual ===============
  const HELP = [
    ['Primeros pasos', `<p>1. Crea o importa tu lista de invitados (pestaña <b>Importar</b>).<br>2. Revisa las mesas/filas en la pestaña <b>Mesas/Filas</b>.<br>3. El día del evento usa el <b>✅ Modo recepción</b> para marcar llegadas.</p><p>Todo se guarda en tu dispositivo y funciona sin internet una vez instalada la app.</p>`],
    ['Importar invitados', `<p>Desde <b>Importar</b> puedes traer la lista de: Excel/CSV, PDF con texto seleccionable, una foto (cámara o galería, con lectura de texto), pegando texto, o Google Sheets/Forms.</p><p>Antes de confirmar verás una vista previa editable. Marca <b>Reemplazar lista actual</b> si no quieres sumar a lo que ya tienes. Formatos de texto que entiende: "Nombre, Mesa 3", "Nombre - 3", columnas Nombre | Mesa, o secciones "MESA 1" con los nombres debajo.</p>`],
    ['Invitados', `<p>Toca un invitado para editarlo (título, mesa/fila, categoría, nota, correo, WhatsApp, acompañante). Toca el <b>círculo</b> de la izquierda para marcar que llegó. Usa el buscador (no distingue acentos) y los filtros Todos / Llegaron / Faltan. <b>Seleccionar</b> permite borrar varios a la vez.</p><p>Si un invitado trae acompañante, la app crea una fila vinculada que se mueve junto a él.</p><p>Tras borrar o mover aparece <b>Deshacer</b> unos segundos.</p>`],
    ['Mesas y filas', `<p>Una <b>mesa</b> es redonda con capacidad; una <b>fila</b> tiene asientos numerados. Toca una para ver sus invitados, buscarlos, moverlos o compartirlos. Si una mesa está llena, la app avisa.</p><p>En <b>Salón</b> ves las mesas dibujadas con colores: gris vacía, dorado con lugares, verde llena, rojo con sobrecupo. Con <b>Acomodar mesas</b> las arrastras para que se parezcan a tu salón.</p><p>El control <b>Tamaño de mesas</b> las encoge o agranda todas a la vez para que quepan más por fila (se guarda en este dispositivo). Las que ya acomodaste a mano conservan su lugar; <b>Orden automático</b> las reparte de nuevo con el tamaño elegido.</p>`],
    ['Modo recepción', `<p>Pensado para la puerta. Escribe el nombre, toca <b>Llegó</b> y la búsqueda se limpia sola para el siguiente. Los que faltan salen primero, y arriba ves el avance. También muestra la mesa y la nota de cada invitado.</p>`],
    ['Estadísticas', `<p>En la pantalla de Invitados, toca <b>📊 Estadísticas</b>: llegadas por hora, por categoría y por mesa, mesas con lugares libres y la lista de quién falta.</p>`],
    ['Sincronizar dispositivos', `<p>Botón <b>🔄</b>: permite usar la misma lista en varios celulares mediante un script gratis de tu cuenta de Google. El primer dispositivo activa la sincronización y copia un código; los demás se unen pegándolo. Hay rol administrador (puede borrar) y colaborador (no puede; el servidor también se lo impide).</p><p>El botón <b>📜</b> muestra la actividad (quién hizo qué y cuándo). Funciona también sin sincronizar: en ese caso solo muestra lo hecho en este dispositivo. Al quitar la llegada de un invitado, la app pide confirmación y deja escribir una nota que queda en la actividad.</p><p>Sin internet todo sigue funcionando; al reconectar se ponen al día. El puntito del botón: verde = al día, amarillo = sincronizando, rojo = error, gris = sin conexión.</p>`],
    ['Compartir, PDF y tarjetas', `<p>En <b>⚙ Ajustes → Compartir / Exportar</b>: resumen en PDF, <b>letreros de mesa</b> (una hoja grande por mesa), <b>tarjetas de puesto</b> (una por invitado, para recortar) y CSV.</p>`],
    ['Respaldo', `<p><b>⚙ Ajustes → Exportar respaldo</b> descarga un archivo con todo el evento. Con <b>Restaurar respaldo</b> lo recuperas (reemplaza los datos de ese evento). La app te recuerda hacer respaldo, más seguido cuando el evento está cerca.</p>`],
    ['Link de solo lectura', `<p>Para que alguien (por ejemplo quien encargó la fiesta) vea quién llegó <b>sin poder modificar nada</b>: abre <b>🔄</b> y toca <b>👁 Copiar link de solo lectura</b>, y envíaselo por WhatsApp. Se abre en el navegador, sin instalar nada, y se actualiza solo.</p><p>Muestra solo nombre, mesa y si llegó: no teléfonos, correos, notas ni historial. Quien tenga el link puede verlo, así que no lo publiques. Si se filtra, cambia la clave de lectura en <b>🔄 → Cambiar las claves del script</b> y el link viejo deja de funcionar.</p><p>La primera vez hace falta tener la clave de lectura en el script (versión 4): <b>Generar claves</b>, copiar las líneas y pegarlas en el script.</p>`],
    ['Personas con acceso (claves personales)', `<p>Con el script <b>versión 5</b>, en <b>🔄 → 👥 Personas con acceso</b> creas un acceso para cada persona: escribes su nombre, eliges <b>Colaborador</b> o <b>Solo lectura</b> y tocas <b>Crear acceso y copiar</b>. Le envías ese código (o link de consulta) y listo.</p><p>• Su nombre sale en el historial: lo pone el servidor, el dispositivo no puede inventarlo.<br>• <b>⛔ Revocar</b> corta solo a esa persona, al instante, sin tocar a las demás.<br>• Cada acceso sirve solo para <b>este evento</b>.<br>• Con el script <b>versión 6</b>, el código de un colaborador es de <b>un solo uso</b>: al abrirlo, ese dispositivo queda amarrado y el código ya no sirve para nadie más. Si nadie lo abre, vence a las 48 horas. Si la persona cambia de celular, toca <b>🔁 Nuevo código</b>.<br>• El script guarda únicamente una huella de la clave. El código solo se puede volver a copiar desde el dispositivo donde lo creaste.<br>• Si alguien reenvía su código, el segundo dispositivo no puede entrar.<br>• Para actualizar el script (una sola vez): copia el código nuevo, pégalo en Apps Script, vuelve a poner tus tres claves y crea una <b>nueva versión</b> de la implementación.</p>`],
    ['Seguridad y claves', `<p>El script de sincronización tiene <b>dos claves</b>: la de <b>administrador</b> (puede todo) y la de <b>colaborador</b> (agrega, edita y marca llegadas, pero el servidor no le deja eliminar) y, opcional, una de <b>solo lectura</b> (solo ve nombre, mesa y llegada). Al crear la sincronización usa <b>🎲 Generar claves</b>: son largas y aleatorias a propósito.</p><p><b>Buenas costumbres:</b><br>• Da el código de <b>colaborador</b> a quien ayuda; el de administrador solo a quien de verdad lo necesite.<br>• No reenvíes el CSV, el PDF ni el respaldo por chats de grupo: tienen todos los datos.<br>• Si pierdes un celular o termina el evento: <b>🔄 → Cambiar las claves del script</b> (los códigos viejos dejan de servir) y después borra en la hoja de Google la pestaña que empieza por <code>sync_</code>.<br>• Activa la verificación en dos pasos en tu cuenta de Google y en la de GitHub.<br>• Si un nombre muestra un apóstrofe delante (por ejemplo <code>'=algo</code>), es una protección: evita que Excel o Sheets lo traten como fórmula.</p>`],
    ['Privacidad de tus invitados (plantilla)', `<p>Los nombres, teléfonos y correos son datos personales. Pide solo lo necesario, evita datos sensibles (salud, religión) salvo que de verdad hagan falta y avisa para qué se usan. Copia y adapta este texto para la invitación, el formulario o el mensaje de WhatsApp:</p><pre id="privTpl" class="help-tpl">Aviso de privacidad — [Nombre del evento]

Para organizar este evento (confirmar tu asistencia, asignarte mesa y atenderte ese día) usamos los datos que nos compartes: tu nombre, [teléfono / WhatsApp / correo] y, si nos lo indicas, [alguna necesidad especial que debamos tener en cuenta].

Solo los ve el equipo organizador. No los vendemos ni los usamos para otra cosa. Los guardaremos hasta [fecha, por ejemplo 30 días después del evento] y luego los eliminaremos.

Si quieres corregir o borrar tus datos, escríbenos a [tu contacto] y lo haremos.

Al enviarnos tus datos aceptas este uso.</pre><button class="btn-ghost full" type="button" data-copy="privTpl">📋 Copiar texto</button><p class="hint" style="margin-top:8px;">Es una plantilla, no asesoría legal. En República Dominicana aplica la ley 172-13 de protección de datos personales: conviene que un abogado la revise para tu caso.</p>`],
    ['Instalar y actualizar', `<p>Instálala desde el menú del navegador ("Agregar a pantalla de inicio"). Cuando hay una versión nueva, <b>cierra la app por completo y ábrela dos veces</b>. Si algo sigue viéndose viejo, borra los datos del sitio (haz un respaldo antes).</p>`],
    ['Problemas comunes', `<p><b>El PDF sale mal ordenado:</b> asegúrate de que tenga texto seleccionable (no una foto).<br><b>El punto de sincronización está rojo:</b> toca 🔄 para ver el motivo (URL o clave, o sin internet).<br><b>No puedo borrar:</b> tu dispositivo es colaborador; pide a un administrador.</p>`]
  ];

  function renderHelp() {
    const body = $('#helpBody');
    if (body.dataset.ready) return;
    body.dataset.ready = '1';
    HELP.forEach(([t, html], i) => {
      const d = el('details', 'help-sec');
      if (i === 0) d.open = true;
      d.appendChild(el('summary', '', t));
      const c = el('div', 'help-content'); c.innerHTML = html; d.appendChild(c);
      body.appendChild(d);
    });
    body.addEventListener('click', async ev => {
      const b = ev.target.closest('[data-copy]');
      if (!b) return;
      const src = document.getElementById(b.dataset.copy);
      if (!src) return;
      try { await navigator.clipboard.writeText(src.textContent); toast('Texto copiado'); }
      catch (e) { prompt('Copia este texto:', src.textContent); }
    });
  }

  // =============== Eventos de UI ===============
  // Solo una ventana abierta a la vez: al abrirse una, se cierran las demás (evita ventanas apiladas).
  function initModalGuard() {
    const modals = Array.from(document.querySelectorAll('.modal'));
    const obs = new MutationObserver(muts => {
      muts.forEach(m => {
        const el = m.target;
        if (el.classList.contains('hidden')) return;
        modals.forEach(o => { if (o !== el && !o.classList.contains('hidden')) o.classList.add('hidden'); });
      });
    });
    modals.forEach(m => obs.observe(m, { attributes: true, attributeFilter: ['class'] }));
  }

  function init() {
    initModalGuard();
    $('#btnStats').addEventListener('click', () => { renderStats(); $('#modalStats').classList.remove('hidden'); });
    $('#btnCloseStats').addEventListener('click', () => $('#modalStats').classList.add('hidden'));

    $('#segCards').addEventListener('click', () => { salonMode = false; arrange = false; renderSalon(); });
    $('#segSalon').addEventListener('click', () => { salonMode = true; renderSalon(); });
    $('#btnSalonArrange').addEventListener('click', () => { arrange = !arrange; renderSalon(); });
    let scaleRaf = 0;
    $('#salonScale').addEventListener('input', e => {
      try { localStorage.setItem(scaleKey(), String(e.target.value)); } catch (er) {}
      cancelAnimationFrame(scaleRaf);
      scaleRaf = requestAnimationFrame(() => renderSalon());
    });
    $('#btnSalonReset').addEventListener('click', () => {
      if (confirm('¿Volver al orden automático de las mesas en el salón?')) { DB.clearTablePositions(); renderSalon(); }
    });
    window.addEventListener('resize', () => { if (salonMode) renderSalon(); });

    $('#btnSignsPdf').addEventListener('click', makeSigns);
    $('#btnCardsPdf').addEventListener('click', makeCards);

    $('#btnHelp').addEventListener('click', () => {
      renderHelp();
      $('#modalSettings').classList.add('hidden');
      $('#modalHelp').classList.remove('hidden');
    });
    $('#btnCloseHelp').addEventListener('click', () => {
      $('#modalHelp').classList.add('hidden');
      $('#modalSettings').classList.remove('hidden');
    });

    $('#btnExportBackup').addEventListener('click', () => { markBackup(); renderBackupInfo(); renderBanners(); });
    $('#btnSettings').addEventListener('click', renderBackupInfo);
    $('#btnRestoreBackup').addEventListener('click', () => $('#fileRestoreBackup').click());
    $('#fileRestoreBackup').addEventListener('change', async e => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        const obj = JSON.parse(await f.text());
        if (!Array.isArray(obj.guests) || !Array.isArray(obj.tables)) throw new Error('inválido');
        if (!confirm(`Esto reemplazará los invitados y mesas/filas de ESTE evento por los del respaldo (${obj.guests.length} invitados, ${obj.tables.length} mesas/filas). ¿Continuar?`)) return;
        DB.restoreBackup(obj);
        $('#modalSettings').classList.add('hidden');
        UI().renderAll();
        toast('Respaldo restaurado');
      } catch (err) { toast('Ese archivo no es un respaldo válido'); }
    });

    document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => setTimeout(renderSalon, 40)));
    const prevState = Sync.onState;
    Sync.onState = () => { if (prevState) prevState(); renderBanners(); };
    setInterval(renderBanners, 30000);
  }

  function render() {
    renderProgress();
    renderSalon();
    renderBanners();
  }

  init();
  setTimeout(render, 0);
  return { render };
})();
