/**
 * Mihon 2 Server — ¡Más mihome que nunca!
 * -------------------------------------------------------------
 * Servidor de manga local para la app Mihon 2.
 *
 *   • Un solo ejecutable (no necesita Python ni Node instalado)
 *   • Interfaz web en http://localhost:8080 para configurarlo todo
 *   • Rutas ilimitadas: añade todas las carpetas de manga que quieras
 *   • Abre .cbz / .zip / .epub y sirve las páginas una a una
 *   • Orden natural de páginas y capítulos (1, 2, 10 …)
 *   • Portadas cover.jpg / cover.png / cover.webp / folder / poster …
 *
 * Uso:
 *   Mihon2Server.exe              → arranca con config.json (puerto 8080)
 *   Mihon2Server.exe --port 9000  → cambia el puerto solo para esta ejecución
 *   Mihon2Server.exe --open       → abre la interfaz en el navegador
 *
 * Desarrollo (con recarga automática):
 *   bun --hot index.ts
 *
 * Compilar a un único ejecutable:
 *   bun build --compile --target=bun-windows-x64 index.ts --outfile Mihon2Server.exe
 */
import { handleRequest, lanUrls, type HttpDeps } from './src/http'
import { loadConfig, configPath, type Config } from './src/config'
import { Scanner } from './src/scan'

// ---------------------------------------------------------------------------
// Argumentos de línea de comandos
// ---------------------------------------------------------------------------

const args = process.argv.slice(2)
const flagPort = (() => {
  const i = args.indexOf('--port')
  if (i >= 0 && args[i + 1]) return Number(args[i + 1])
  return undefined
})()
const wantOpen = args.includes('--open')
const quiet = args.includes('--quiet')

// ---------------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------------

function safeLoad(): ReturnType<typeof loadConfig> {
  try {
    return loadConfig()
  } catch (e) {
    console.error(`No se pudo leer ${configPath()}: ${(e as Error).message}`)
    console.error('Arrancando con configuración vacía…')
    return { config: { port: 8080, routes: [] }, firstRun: false }
  }
}

let { config, firstRun } = safeLoad()
const scanner = new Scanner(() => config)

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------

type BunServer = ReturnType<typeof Bun.serve>
let server: BunServer | null = null
let runningPort = 0

const deps: HttpDeps = {
  getConfig: () => config,
  setConfig: (c: Config) => { config = c },
  scanner,
  getRunningPort: () => runningPort,
  onPortChange: (newPort) => {
    start(newPort)
    banner(newPort)
  },
}

function start(port: number): void {
  if (server) {
    try { server.stop(true) } catch { /* el puerto ya estaba cerrado */ }
  }
  server = Bun.serve({
    port,
    hostname: '0.0.0.0',
    fetch: (req) => handleRequest(req, deps),
    error: (err) => new Response(`Error interno: ${err.message}`, { status: 500 }),
  })
  runningPort = port
}

function banner(port: number): void {
  if (quiet) return
  const ips = lanUrls(port)
  console.log('')
  console.log('  ┌─────────────────────────────────────────────────┐')
  console.log('  │      Mihon 2 Server — ¡Más mihome que nunca!    │')
  console.log('  └─────────────────────────────────────────────────┘')
  console.log(`  Interfaz (este PC):     http://localhost:${port}`)
  for (const ip of ips) console.log(`  Desde tu teléfono:      ${ip}   ← usa esta URL`)
  console.log(`  Configuración:          ${configPath()}`)
  console.log('')
  console.log('  La app Mihon 2 debe estar en la MISMA red (WiFi) que este PC.')
  console.log('  Mantén esta ventana abierta mientras lees. ¡Listo!')
  console.log('')
}

function openBrowser(urlStr: string): void {
  try {
    const platform = process.platform
    if (platform === 'win32') {
      Bun.spawn({ cmd: ['cmd', '/c', 'start', '', urlStr], stdout: 'ignore', stderr: 'ignore' })
    } else if (platform === 'darwin') {
      Bun.spawn({ cmd: ['open', urlStr], stdout: 'ignore', stderr: 'ignore' })
    } else {
      Bun.spawn({ cmd: ['xdg-open', urlStr], stdout: 'ignore', stderr: 'ignore' })
    }
  } catch { /* si no hay navegador, no pasa nada */ }
}

// ---------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------

const envPort = Number(process.env.MIHON2_PORT ?? 0)
const port = flagPort ?? (envPort || config.port)

start(port)
banner(port)

if (firstRun && !quiet) {
  console.log('  Primera ejecución: se creó config.json con los valores por defecto.')
  console.log('  Añade tus carpetas de manga desde la interfaz web.')
  console.log('')
}

if (firstRun || wantOpen) openBrowser(`http://localhost:${port}`)

process.on('SIGINT', () => {
  if (!quiet) console.log('\nApagando Mihon 2 Server… ¡hasta la próxima!')
  try { server?.stop(true) } catch { /* */ }
  process.exit(0)
})

process.on('uncaughtException', (err) => {
  console.error('Error no controlado:', err)
})
