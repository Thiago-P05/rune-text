# Editor Archivos para OpenCode Rune

Extensión local `rune-text` 0.5.0. Panel **Editor Archivos** para leer y editar los archivos del proyecto, nativo de Rune (sin motor web).

## Instalación

Copiá `plugin/` a `%APPDATA%\rune-opencode\plugins\rune-text` y recargá desde **Ajustes → Extensiones → Plugins**. Pide solo `workspace-write` (guardar archivos).

## Uso

- **Ctrl+Alt+E** o el selector **+** del panel lateral abre el editor.
- Los `.md` abren en vista previa; **Editar** pasa al texto. El resto abre en lectura con resaltado.
- **Ctrl+F** busca (Enter siguiente, Esc cierra) y **Ctrl+S** guarda.
- Cada archivo abierto es una pestaña; el punto indica cambios sin guardar.

## Límites y seguridad

- Solo sesiones locales. Edita hasta 1 MB y lee hasta 8 MB, en UTF-8. Conserva BOM y CRLF.
- Antes de guardar relee el archivo: si cambió por fuera, avisa y no lo pisa.
- No recuerda el desplazamiento al cambiar de pestaña.

## Desarrollo

La fuente vive en `plugin`. La versión anterior, con página web propia (`src/`, `fonts/`, `build.cjs`), queda en el historial de Git.

```sh
node --test "tests/*.test.cjs"
```

## Licencia

[MIT](LICENSE). Podés usarlo, modificarlo y compartirlo conservando el aviso de copyright.
