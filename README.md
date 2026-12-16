# Manejo de Eventos — Mesas e Invitados

PWA 100% sin backend para organizar invitados y mesas de un evento. Todo se guarda con
`localStorage` en el propio dispositivo; no depende de ningún servidor una vez instalada.

## Estructura

```
index.html          → interfaz (una sola página, navegación por pestañas)
css/style.css        → estilos
js/db.js              → capa de datos (localStorage)
js/importers.js       → parsers de Excel/CSV, PDF, imagen (OCR) y texto libre
js/app.js             → controlador de la interfaz
manifest.json         → metadatos de instalación (PWA)
sw.js                  → service worker (cachea todo para uso offline)
vendor/                → librerías de terceros ya incluidas (sin CDN, offline)
tessdata/spa.traineddata.gz → modelo de reconocimiento de texto en español (offline)
icons/                 → íconos de la app
```

## Cómo importar invitados

Hay 4 formas, todas procesadas en el propio dispositivo:

1. **Excel / CSV** — busca automáticamente columnas llamadas "nombre" y "mesa" (o similares).
   Si no encuentra encabezados, asume que la primera columna es el nombre y la segunda la mesa.
2. **PDF** — extrae el texto seleccionable del documento.
3. **Foto / Escaneo** — usa reconocimiento óptico (OCR) sobre una foto tomada con la cámara o
   una imagen de la galería.
4. **Pegar texto** — para pegar manualmente una lista.

En los casos de PDF, foto y texto, el resultado pasa primero por una **pantalla de revisión**
donde puedes corregir el texto detectado antes de convertirlo en invitados (esto cubre el
"seleccionar el texto" que mencionaste). Luego se muestra una **vista previa editable** fila por
fila antes de confirmar la importación.

Formatos de línea que el parser de texto entiende:
```
Ana Pérez, Mesa 3
Ana Pérez - Mesa 3
Mesa 3: Ana Pérez, Juan López, María Díaz
Ana Pérez                (sin mesa; se puede asignar después)
```

## Nota sobre el OCR (Foto/Escaneo)

El modelo de reconocimiento en español (`tessdata/spa.traineddata.gz`, ~1.1 MB) ya viene
empaquetado dentro del proyecto, así que **el OCR también funciona offline** una vez que la app
fue instalada/visitada la primera vez (el service worker lo cachea junto con todo lo demás).

## Publicar en GitHub Pages

1. Crea un repositorio nuevo (ej. `manejo-de-eventos`) y sube **todo el contenido de esta
   carpeta** tal cual (sin subcarpetas extra).
2. En GitHub: **Settings → Pages → Source: Deploy from a branch**, rama `main`, carpeta `/root`.
3. Espera 1–2 minutos y entra a `https://tu-usuario.github.io/manejo-de-eventos/`.
4. Desde el celular, abre esa URL en Chrome y usa **"Agregar a pantalla de inicio"** (o el
   banner de instalación que aparece automáticamente) para instalarla como app.

No hace falta configurar nada más: no hay build step, no hay backend, no hay variables de
entorno. Es HTML/CSS/JS estático.

## Probar localmente antes de subir

Los service workers no funcionan abriendo el `index.html` directo con `file://`. Sirve la
carpeta con cualquier servidor estático simple, por ejemplo:

```bash
cd eventos
python3 -m http.server 8080
```

Y abre `http://localhost:8080` en el navegador.

## Respaldo de datos

Como todo vive en `localStorage` del navegador, los datos son **por dispositivo y por
navegador**. Desde Ajustes (⚙) puedes exportar un respaldo en JSON. Si en el futuro quieres
sincronizar entre varios dispositivos (por ejemplo tú y un vendedor en campo), eso ya
requeriría un backend — lo cual queda fuera del alcance de esta primera versión, tal como
pediste.

## Sincronizar entre dispositivos (opcional)
🔄 en la cabecera. Requiere un Google Apps Script propio (`apps-script/Codigo.gs`, versión 3):
1. Pégalo en una hoja de Google (Extensiones → Apps Script).
2. En la app toca **Generar claves** y **Copiar las líneas**; reemplaza en el script las líneas `CLAVE_ADMIN`, `CLAVE_COLAB` y `CLAVE_LECTURA`. Cada clave debe tener 16+ caracteres (el script rechaza claves cortas o de ejemplo). La de lectura es opcional.
3. Implementar → Aplicación web (ejecutar como: yo; acceso: cualquier persona) y pega la URL `/exec` en la app.
4. En los demás dispositivos usa el código del evento. Gana el cambio más reciente por invitado/mesa.

### Link de solo lectura (v45)
`ver.html` es una página de consulta: con la clave de lectura (script v4) muestra el avance y quién llegó (solo nombre, mesa y llegada; sin contacto, notas ni historial) y nunca envía cambios. En 🔄 → **Copiar link de solo lectura** (formato corto `ver.html#V1.…`, ~120 caracteres; los links largos `EVR.` anteriores siguen funcionando). El servidor ignora cualquier escritura con esa clave. Si el link se filtra, cambia la clave de lectura.

### Personas con acceso (v47, script v5)
En 🔄 → 👥 Personas con acceso, el administrador crea una clave por persona (colaborador o solo lectura), ligada a un evento. El script guarda solo el hash en la pestaña `personas`; el nombre en el historial lo pone el servidor; revocar es inmediato y no afecta a los demás. Las claves compartidas anteriores siguen funcionando. Para actualizar: pegar el script nuevo y crear una nueva versión de la implementación.

### Salón e historial (v50)
Control "Tamaño de mesas" (40–120 %) en el plano del salón: al encoger, caben más mesas por fila en el orden automático; se guarda por evento en el dispositivo. El historial de actividad se agrupa por día (Hoy abierto, resumen por día, filtro por persona).

### Códigos de un solo uso (v49, script v6)
El código de una persona colaboradora se canjea: en su primera conexión el dispositivo genera una clave propia y el código original deja de servir (un reenvío no entra). Sin abrir, vence a las 48 h. 🔁 Nuevo código lo vuelve a emitir. Los accesos de solo lectura no se canjean. Con script v5 todo sigue como antes (sin canje).

### Seguridad (v44)
- **Roles reales:** la clave de colaborador no puede eliminar nada; el servidor lo rechaza y devuelve el registro. El código de colaborador solo lleva esa clave.
- **Textos:** todo lo que llega de fuera (sincronización, importaciones, respaldos) se limpia y valida (tipos, largos, sin etiquetas HTML, solo URLs de Google Apps Script). En la hoja de Google todo se escribe como texto y el CSV neutraliza fórmulas (`=`, `+`, `-`, `@`).
- **Script:** `@OnlyCurrentDoc` (solo accede a su hoja), pausa de 5 min tras 20 intentos con clave incorrecta, límites de tamaño y fechas.
- **CSP:** `index.html` limita a qué sitios puede conectarse la app (solo Google Apps Script, Google Sheets, EmailJS y ella misma).
- **Cambiar claves:** 🔄 → "Cambiar las claves del script" (útil al perder un celular o al terminar el evento).

### Actualizar el script de Google
Pega el nuevo código, reemplaza las 2 líneas de claves (o usa 🔄 → Cambiar las claves), y luego **Implementar → Administrar implementaciones → ✏️ → Versión: Nueva versión → Implementar** (la URL no cambia).
Como v3 limita el permiso a la hoja (`@OnlyCurrentDoc`), Google puede pedir autorizar de nuevo: en el editor, elige la función `doGet`, pulsa **Ejecutar** y acepta.
