# Editor Archivos para OpenCode Rune

Extensión local `rune-text` 0.4.1. Añade el panel **Editor Archivos**, con icono de carpeta espejado, al selector de pestañas laterales de Rune.

## Instalación

Copiá el contenido de `plugin/` a `%APPDATA%\rune-opencode\plugins\rune-text` (Windows). En Rune, recargá el plugin desde **Ajustes › Extensiones › Plugins** y pulsá **Habilitar**. Pide los permisos `workspace-write` (guardar archivos) y `embeds` (editor con colores).

## Uso

1. Abrí el selector **+** del panel lateral y elegí **Editor Archivos**.
2. Usá el árbol de archivos nativo o el filtro **Filtrar archivos**. Enter abre la primera coincidencia.
3. Los `.md` abren renderizados: el **lápiz** pasa a editar y el **ojo** vuelve al renderizado. Los demás archivos abren directamente para editar.
4. El editor usa la fuente, los colores (tema `amoled`), los números y el ajuste de línea del visor de Rune. Guardá con **Ctrl+S** o con el botón, que aparece solo si hay cambios.
5. Si abrís varios archivos aparecen pestañas dentro del panel; el punto ámbar indica cambios sin guardar. Cerrar una pestaña modificada pide confirmación.

## Límites y seguridad

- Solo sesiones locales; texto UTF-8 hasta 256 KB, con saltos de línea uniformes. Se conservan BOM y CRLF.
- Antes de escribir se relee el archivo: si cambió fuera del editor, no se sobrescribe. El guardado es atómico y conserva los cambios en pantalla para copiarlos.
- Abre y edita cualquier archivo de texto del proyecto, incluidos `.env*`, `opencode.json(c)` y claves. Solo rechaza rutas fuera del proyecto y nombres inválidos en Windows.

## Cómo funciona

- `ui.field` no admite colores, así que el editor es una página propia (`src/editor.html`) dentro de `ui.embed`: un `textarea` transparente sobre el texto coloreado. Requiere la capacidad `embeds`. Si el motor web no está disponible, usa el campo nativo sin colores.
- El texto se mantiene en el `Editor` de Rune; antes de guardar, copiar, cerrar o cambiar de vista se lee el texto más reciente de la página.
- Para que abra rápido, el panel deja siempre una página vacía lista. Si el motor web todavía arranca, se ve el texto sin colores; pasados 1,5 s se puede editar en el campo nativo, y los colores entran cuando el campo pierde el foco.
- Si Rune suspende la página, se rehace con el texto del `Editor`; nunca se toma por vacía.

## Desarrollo

Tras cambiar `src/editor.html`, regenerá `plugin/page.js` con `node build.cjs`. `fonts/` contiene un recorte de [OpenMono](https://github.com/anomalyco/openmono) (SIL OFL 1.1, ver `fonts/OFL.txt`).

```sh
node --check plugin/init.js
node test.cjs
```

La fuente vive en `plugin`. La instalación local está en `%APPDATA%\rune-opencode\plugins\rune-text` (Windows). En esta versión de Rune, tras copiar una modificación hay que recargar el plugin desde **Ajustes › Extensiones › Plugins › Inspeccionar › Recargar** y volver a habilitarlo cuando Rune lo pida.
