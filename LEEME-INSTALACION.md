# 📦 Mihon 2 Server + source actualizado — Guía de instalación

Este paquete convierte tu PC en un servidor de manga para **Mihon 2**, sin Python
y con interfaz gráfica. También corrige los 3 bugs del source de la app
(archivos .cbz/.zip/.epub, orden de páginas y portadas).

## Contenido del paquete

```
├── mihon2-server/          ← EL PROGRAMA DEL PC (copia esta carpeta a tu repo)
├── .github/workflows/
│   └── build-server.yml    ← Workflow que compila el .exe en GitHub Actions
├── source-localserver/src/main/kotlin/eu/kanade/tachiyomi/source/localserver/
│   └── LocalServerSource.kt ← SOURCE NUEVO de la app (reemplaza el actual)
└── LEEME-INSTALACION.md    ← este archivo
```

---

## Paso 1 — Copia los archivos a tu repositorio

En tu PC, en la carpeta del repo (`C:\Users\Juan Pablo\Documents\GitHub\mihon`):

1. Copia la carpeta **`mihon2-server/`** a la raíz del repo.
2. Copia **`.github/workflows/build-server.yml`** a `.github/workflows/`
   (junto a tu `buildapk.yml` existente).
3. **Reemplaza** el archivo
   `source-localserver/src/main/kotlin/eu/kanade/tachiyomi/source/localserver/LocalServerSource.kt`
   con el de este paquete (mismo nombre, misma ruta).

> No hay que tocar nada más: ni el lector, ni la biblioteca, ni las descargas.
> El resto de la app queda intacto. `AndroidSourceManager.kt`, el manifest y el
> `build.gradle.kts` del módulo NO necesitan cambios (el source nuevo mantiene
> las mismas constantes e inyecciones).

## Paso 2 — Sube y deja que GitHub compile

```bash
git add mihon2-server .github/workflows/build-server.yml source-localserver
git commit -m "Añade Mihon 2 Server (exe) + source con soporte cbz/orden/portadas"
git push
```

En GitHub → pestaña **Actions** verás DOS workflows:

- **Build APK** (el de siempre) → APK de Mihon 2 para el teléfono.
- **Build Mihon 2 Server** (nuevo) → artefactos:
  - `Mihon2Server-Windows` ← **descarga este** (contiene `Mihon2Server.exe`)
  - `Mihon2Server-Linux`, `Mihon2Server-macOS` (por si acaso)

## Paso 3 — Ejecuta el servidor en tu PC

1. Descomprime el artefacto `Mihon2Server-Windows` en una carpeta (ej. `C:\Mihon2Server`).
2. Doble clic a **`Mihon2Server.exe`**.
   - Si Windows muestra "Protección de Windows": *Más información → Ejecutar de todas formas*.
   - Si el firewall pregunta: marca **Redes privadas** y acepta.
3. Se abre solo tu navegador con la interfaz de administración
   (`http://localhost:8080`). Mantén la ventana negra del servidor abierta.

> El exe es portable: no instala nada. Para "instalarlo" de verdad, crea un
> acceso directo a `Mihon2Server.exe` en el Escritorio o en `shell:startup`
> (Win+R → `shell:startup`) para que arranque con Windows.

## Paso 4 — Añade tus carpetas de manga

En la interfaz web, sección **Rutas de manga**:

1. Escribe la carpeta, ej: `C:\Users\Juan Pablo\Documents\Manga`
2. Pulsa **Probar ruta** (te dice cuántas subcarpetas/archivos hay).
3. Pulsa **Añadir ruta**. Repite con todas las que quieras — **no hay límite**.
4. Tus series aparecen abajo en **Tu biblioteca**, con portadas y capítulos.

Estructuras que reconoce (detección automática):

- **Biblioteca**: `Manga\One Piece\Capítulo 01\001.jpg`
- **Serie única**: `One Piece\Capítulo 01\001.jpg` o `One Piece\vol01.cbz`
- **Comprimidos**: `.cbz`, `.zip`, `.epub` → se abren **página a página**
- **Volúmenes**: `One Piece\Tomo 01\Capítulo 3\...` → «Tomo 01 - Capítulo 3»
- **Imágenes sueltas**: una carpeta de fotos = un capítulo único
- **Portadas**: `cover.jpg/png/webp`, `portada.*`, `folder.*`, `poster.*`

## Paso 5 — Conecta Mihon 2 (el teléfono)

1. Instala el APK nuevo (workflow **Build APK** de siempre).
2. El teléfono y el PC deben estar en el **mismo WiFi**.
3. En Mihon 2: **Ajustes → Avanzado → Servidor local** → pega la URL que la
   interfaz del servidor te muestra (ej. `http://192.168.1.104:8080`).
4. Ve a **Examinar → Servidor Local PC** → tus series. Descarga y lee igual
   que con cualquier otra fuente. El lector, la biblioteca y las descargas
   funcionan exactamente igual que siempre.

---

## Qué se arregló con respecto a la versión anterior

| Bug antes | Ahora |
|---|---|
| Los capítulos `.cbz/.zip/.epub` no se abrían (el archivo entero se enviaba como una sola "página") | El servidor **extrae cada página** bajo demanda: el lector recibe las imágenes una a una, como en cualquier fuente online |
| Páginas desordenadas: `1, 10, 11, 2` (orden alfabético) | **Orden natural**: `1, 2, 10, 11` (también en capítulos) |
| Solo se veía la portada si era exactamente `cover.jpg` | **Portadas** jpg/png/webp/avif/gif + `portada.*` `folder.*` `poster.*` |
| No había números ni fechas de capítulo | Número (`Capítulo 12.5` → 12.5) y fecha de modificación incluidos |
| URL fija en el código | La URL ya era configurable en Ajustes → Avanzado (se mantiene) |

## Preguntas frecuentes

**¿Necesito Python?** No. Ni Python ni Node ni nada: solo `Mihon2Server.exe`.

**¿Necesito internet?** No. Todo va por tu red local (WiFi de casa).

**¿Puedo cambiar el puerto?** Sí, en la interfaz → *Ajustes y estado*. Recuerda
actualizar la URL en la app después.

**Mi IP cambió.** Actualiza la URL en Mihon 2 (Ajustes → Avanzado → Servidor
local). Mejor aún: reserva la IP de tu PC en la configuración del router.

**No aparecen series.** Comprueba en la interfaz que la ruta no dé error, que
haya subcarpetas con imágenes o .cbz dentro, y pulsa «Volver a escanear».

**¿Y mis .cbr/.rar?** No se pueden abrir (formato cerrado). Renómbralos a
`.cbz` SOLO si son realmente ZIP por dentro; si no, conviértelos con cualquier
conversor (p. ej. con ComicRack o `7-Zip` → extraer → recomprimir como .zip y
renombra a .cbz).

**¿Es seguro?** Solo lectura, solo tu red local, sin subir nada a internet.
