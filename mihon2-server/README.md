# Mihon 2 Server — ¡Más mihome que nunca!

Servidor de manga local para la app **Mihon 2**. Un solo ejecutable, sin Python,
sin Node, sin instalar nada: lo ejecutas, añades tus carpetas y a leer.

## Qué hace

- Sirve tu manga por HTTP a la app Mihon 2 (misma red WiFi).
- **Rutas ilimitadas**: añade todas las carpetas que quieras desde la interfaz web.
- **Abre .cbz / .zip / .epub página a página** (no hace falta descomprimir nada).
- **Orden natural**: página 2 va antes que la página 10; capítulo 2 antes que el 10.
- **Portadas** `cover.jpg` / `cover.png` / `cover.webp` / `portada.*` / `folder.*` / `poster.*`.
- Números de capítulo y fechas detectados automáticamente.
- Interfaz web de administración en `http://localhost:8080`.
- Cero dependencias: solo el ejecutable y un `config.json`.

## Uso

```bash
# Desarrollo (con recarga automática al guardar):
bun --hot index.ts

# Ejecutar normal:
bun index.ts

# Compilar a UN SOLO ejecutable (Windows / Linux / macOS):
bun build --compile --target=bun-windows-x64 index.ts --outfile Mihon2Server.exe
bun build --compile --target=bun-linux-x64   index.ts --outfile mihon2-server-linux
bun build --compile --target=bun-darwin-arm64 index.ts --outfile mihon2-server-macos

# Opciones:
#   --port 9000   cambia el puerto solo para esta ejecución
#   --open        abre la interfaz en el navegador
#   --quiet       menos mensajes en consola
```

En el repositorio hay un workflow de GitHub Actions (`.github/workflows/build-server.yml`)
que compila todo automáticamente: haz push y descarga el artefacto **Mihon2Server-Windows**.

## Estructura del proyecto

```
mihon2-server/
├── index.ts        Punto de entrada: argumentos, arranque, banner, navegador
├── admin.html      Interfaz web de administración (autocontenida, sin CDN)
├── src/
│   ├── config.ts   config.json (puerto + rutas), carga/guardado atómico
│   ├── http.ts     Enrutador HTTP: /api/*, /files/*, interfaz admin
│   ├── scan.ts     Escáner de biblioteca: series, capítulos, volúmenes, portadas
│   ├── util.ts     Orden natural, tipos, URLs seguras, números de capítulo
│   └── zip.ts      Lector ZIP/CBZ/EPUB con acceso aleatorio (node:zlib)
└── package.json    Scripts (dev / start / compile:*)
```

## Estructura de manga reconocida

El escáner detecta automáticamente el formato de cada ruta:

| Modo | Estructura |
|---|---|
| **Biblioteca** | `Manga/One Piece/c001/*.jpg` — cada subcarpeta de la ruta es una serie |
| **Serie única** | `One Piece/c001/*.jpg` o `One Piece/vol01.cbz` — la ruta ES la serie |
| **Capítulos sueltos** | `Vacaciones/001.jpg 002.jpg` — una carpeta de imágenes = un capítulo único |
| **Volúmenes** | `One Piece/Tomo 01/Capítulo 3/*.jpg` → capítulo «Tomo 01 - Capítulo 3» |
| **Serie comprimida** | `MiSerie.cbz` directamente en la ruta = una serie de un capítulo |

Capítulos: carpetas con imágenes (jpg, png, webp, gif, avif, bmp) o archivos
**.cbz / .zip / .epub**. Metadatos opcionales con `details.json` en la carpeta de
la serie: `{"author": "…", "description": "…", "genre": ["Acción"], "status": "ongoing"}`.

⚠️ `.cbr / .rar / .7z` no se pueden abrir (formatos cerrados). Conviértelos a `.cbz`.

## API

| Endpoint | Descripción |
|---|---|
| `GET /` | Interfaz de administración |
| `GET /api/status` | Estado: puerto, IPs, nº series, avisos |
| `GET/PUT /api/config` | Leer/guardar configuración |
| `POST /api/routes` · `PATCH/DELETE /api/routes/:id` | Gestionar rutas |
| `GET /api/library[?refresh=1]` | Series para la app (título, url, portada) |
| `GET /api/manga?url=…` | Detalles + capítulos de una serie |
| `GET /api/pages?url=…` | Páginas de un capítulo (carpeta o comprimido) |
| `GET /api/page?file=…&index=N` | Una página extraída de un .cbz/.zip/.epub |
| `GET /files/<ruta>/<…>` | Archivos estáticos y listados navegables |

## Configuración (`config.json`)

Vive junto al ejecutable. Puedes editarlo a mano o desde la interfaz web:

```json
{
  "port": 8080,
  "routes": [
    { "id": "r1a2b3", "name": "Mi manga", "path": "C:\\Users\\Yo\\Documents\\Manga", "enabled": true }
  ]
}
```

## Conectar la app

1. Ejecuta `Mihon2Server.exe` (permítelo en el firewall: **redes privadas**).
2. Abre la interfaz que se abre sola y añade tus carpetas.
3. En Mihon 2: **Ajustes → Avanzado → Servidor local** → pega la URL
   `http://<IP-de-tu-PC>:8080` (la interfaz te la muestra lista para copiar).
4. Tus series aparecen en la fuente **«Servidor Local PC»**.

## Límites conocidos

- `.cbr/.rar/.7z` sin soporte (usa CBZ/ZIP).
- ZIP64 (archivos > 4 GB) sin soporte.
- ZIP cifrados (con contraseña) sin soporte.
- La IP de tu PC puede cambiar si el router usa DHCP: fija una IP estática o
  reserva DHCP para tu PC, o actualiza la URL en Ajustes de la app.
