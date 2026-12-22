/**
 * config.ts — configuración persistente del servidor.
 *
 * El archivo config.json vive junto al ejecutable (o junto al código cuando
 * se ejecuta en modo desarrollo con `bun --hot`). Se puede editar a mano o
 * desde la interfaz web; la interfaz escribe en él automáticamente.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

export const APP_NAME = 'Mihon 2 Server'
export const APP_VERSION = '1.0.0'
export const APP_TAGLINE = '¡Más mihome que nunca!'
export const DEFAULT_PORT = 8080

export interface Route {
  id: string
  name: string
  /** Ruta absoluta de una carpeta del PC (Windows: "C:\\Users\\...\\Manga"). */
  path: string
  enabled: boolean
}

export interface Config {
  port: number
  routes: Route[]
}

/** Detecta si el proceso es el .exe compilado o `bun` en desarrollo. */
export function isCompiledBinary(): boolean {
  return !/\bbun(\.exe|-debug)?$/i.test(process.execPath)
}

export function configDir(): string {
  if (process.env.MIHON2_CONFIG_DIR) return process.env.MIHON2_CONFIG_DIR
  return isCompiledBinary()
    ? path.dirname(process.execPath)
    : import.meta.dir + '/..'
}

export function configPath(): string {
  return path.join(configDir(), 'config.json')
}

export interface LoadedConfig {
  config: Config
  /** true si el archivo no existía y se acaba de crear con valores por defecto. */
  firstRun: boolean
}

export function loadConfig(): LoadedConfig {
  const file = configPath()
  if (!fs.existsSync(file)) {
    const fresh: Config = { port: DEFAULT_PORT, routes: [] }
    saveConfig(fresh)
    return { config: fresh, firstRun: true }
  }
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch (e) {
    throw new Error(`config.json inválido: ${(e as Error).message}`)
  }
  const obj = (raw ?? {}) as Record<string, unknown>
  const port = Number(obj.port)
  const routes = Array.isArray(obj.routes) ? obj.routes : []
  const config: Config = {
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT,
    routes: routes
      .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
      .map((r) => ({
        id: String(r.id ?? newId()),
        name: String(r.name ?? 'Ruta'),
        path: String(r.path ?? ''),
        enabled: r.enabled !== false,
      }))
      .filter((r) => r.path.length > 0),
  }
  return { config, firstRun: false }
}

/** Escritura atómica: primero a un archivo temporal y luego rename. */
export function saveConfig(config: Config): void {
  const file = configPath()
  const tmp = file + '.tmp'
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf-8')
  fs.renameSync(tmp, file)
}

export function newId(): string {
  return 'r' + Math.random().toString(36).slice(2, 8)
}

/** Valida que una ruta exista y sea una carpeta. */
export function validateRoutePath(p: string): { ok: true } | { ok: false; error: string } {
  if (!p || !p.trim()) return { ok: false, error: 'Escribe la ruta de una carpeta' }
  try {
    const stat = fs.statSync(p.trim())
    if (!stat.isDirectory()) return { ok: false, error: 'La ruta existe pero no es una carpeta' }
    return { ok: true }
  } catch {
    return { ok: false, error: 'No encuentro esa carpeta en este PC' }
  }
}
