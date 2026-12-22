/**
 * http.ts — servidor HTTP y enrutador (Bun.serve, sin dependencias).
 *
 * Endpoints:
 *   GET  /                          → interfaz de administración (admin.html)
 *   GET  /api/status                → estado del servidor
 *   GET/PUT /api/config             → leer/guardar configuración (puerto, rutas)
 *   POST /api/routes                → añadir ruta { name, path }
 *   PATCH/DELETE /api/routes/:id    → editar / eliminar ruta
 *   GET/POST /api/scan[?refresh=1]  → biblioteca escaneada (con caché)
 *   GET  /api/library               → lista de series (para la app)
 *   GET  /api/manga?url=…           → detalles + capítulos de una serie
 *   GET  /api/pages?url=…           → páginas de un capítulo (¡abre .cbz/.zip/.epub!)
 *   GET  /api/page?file=…&index=N   → una página extraída de un archivo comprimido
 *   GET  /files/<ruta>/<…>          → archivos y listados de carpetas
 */
import { readdir, stat } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import * as path from 'node:path'
import { networkInterfaces } from 'node:os'
import adminHtml from '../admin.html' with { type: 'text' }
import {
  APP_NAME, APP_TAGLINE, APP_VERSION, newId, saveConfig, validateRoutePath,
  type Config, type Route,
} from './config'
import { Scanner } from './scan'
import {
  contentTypeOf, formatBytes, isImageFile, naturalCompare, parseFileUrl,
} from './util'
import { extractZipEntry, listZipImages } from './zip'

const startedAt = Date.now()

export interface HttpDeps {
  getConfig: () => Config
  setConfig: (c: Config) => void
  scanner: Scanner
  /** Puerto en el que ESCUCHA el proceso ahora mismo (puede diferir del config). */
  getRunningPort: () => number
  /** Se llama cuando cambia el puerto para reiniciar el listener. */
  onPortChange: (newPort: number) => void
}

export function lanUrls(port: number): string[] {
  const urls = new Set<string>()
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) urls.add(`http://${ni.address}:${port}`)
    }
  }
  return [...urls]
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

function withCors(res: Response): Response {
  const headers = new Headers(res.headers)
  headers.set('access-control-allow-origin', '*')
  headers.set('access-control-allow-methods', 'GET, HEAD, PUT, PATCH, POST, DELETE, OPTIONS')
  headers.set('access-control-allow-headers', 'content-type')
  headers.set('x-mihon2-server', APP_VERSION)
  return new Response(res.body, { status: res.status, headers })
}

function errorJson(message: string, status = 400): Response {
  return json({ error: message }, status)
}

// ---------------------------------------------------------------------------

export async function handleRequest(req: Request, deps: HttpDeps): Promise<Response> {
  const url = new URL(req.url)
  const p = url.pathname

  if (req.method === 'OPTIONS') {
    return withCors(new Response(null, { status: 204 }))
  }

  // ------------------------------------------------------- interfaz admin
  if (p === '/' || p === '/index.html' || p === '/admin') {
    return withCors(new Response(adminHtml, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }))
  }
  if (p === '/favicon.ico') {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <rect width="64" height="64" rx="14" fill="#f43f5e"/>
      <path d="M32 14 14 28v20h12V36h12v12h12V28L32 14z" fill="#fff"/>
    </svg>`
    return withCors(new Response(svg, { headers: { 'content-type': 'image/svg+xml' } }))
  }

  // ------------------------------------------------------------- /api/…
  if (p.startsWith('/api/')) {
    try {
      const res = await handleApi(req, url, deps)
      return withCors(res)
    } catch (e) {
      return withCors(errorJson((e as Error).message || 'Error interno', 500))
    }
  }

  // ------------------------------------------------------------ /files/…
  if (p.startsWith('/files/')) {
    return withCors(await handleFiles(req, url, deps))
  }

  return withCors(new Response('404 — página no encontrada', { status: 404 }))
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

async function handleApi(req: Request, url: URL, deps: HttpDeps): Promise<Response> {
  const p = url.pathname
  const config = deps.getConfig()
  const scanner = deps.scanner

  // ---- estado
  if (p === '/api/status' && req.method === 'GET') {
    const enabled = config.routes.filter((r) => r.enabled)
    const library = await scanner.getLibrary()
    const runningPort = deps.getRunningPort()
    return json({
      ok: true,
      app: APP_NAME,
      tagline: APP_TAGLINE,
      version: APP_VERSION,
      port: runningPort,
      ips: lanUrls(runningPort),
      localhost: `http://localhost:${runningPort}`,
      routes: config.routes.length,
      enabledRoutes: enabled.length,
      mangaCount: library.manga.length,
      chapterCount: library.routes.reduce((n, r) => n + r.manga.reduce((m, x) => m + x.chapterCount, 0), 0),
      warnings: [...new Set(library.routes.flatMap((r) => r.warnings))].slice(0, 20),
      routeErrors: library.routes.filter((r) => r.error).map((r) => ({ id: r.routeId, error: r.error })),
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      scannedAt: library.scannedAt,
    })
  }

  // ---- configuración
  if (p === '/api/config') {
    if (req.method === 'GET') return json(config)
    if (req.method === 'PUT') {
      const body = (await req.json()) as Partial<Config>
      const next: Config = {
        port: config.port,
        routes: config.routes,
      }
      if (body.port !== undefined) {
        const port = Number(body.port)
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          return errorJson('Puerto inválido (1-65535)')
        }
        next.port = port
      }
      if (Array.isArray(body.routes)) {
        const routes: Route[] = []
        const seen = new Set<string>()
        for (const r of body.routes) {
          const route = r as Partial<Route>
          if (!route.path) continue
          const id = String(route.id ?? newId())
          if (seen.has(id)) continue
          seen.add(id)
          routes.push({
            id,
            name: String(route.name || path.basename(route.path) || 'Ruta'),
            path: String(route.path),
            enabled: route.enabled !== false,
          })
        }
        next.routes = routes
      }
      const changingPort = next.port !== config.port
      deps.setConfig(next)
      saveConfig(next)
      scanner.invalidate()
      if (changingPort) {
        // Respondemos primero y luego reiniciamos el listener en el nuevo puerto.
        setTimeout(() => deps.onPortChange(next.port), 150)
        return json({ ok: true, restarted: true, port: next.port })
      }
      return json({ ok: true, port: next.port })
    }
    return errorJson('Método no permitido', 405)
  }

  // ---- validar una ruta SIN crearla (botón "Probar ruta")
  if (p === '/api/routes/test' && req.method === 'POST') {
    const body = (await req.json()) as { path?: string }
    const target = String(body.path || '').trim()
    const check = validateRoutePath(target)
    if (!check.ok) return errorJson(check.error)
    const entries = await readdir(target, { withFileTypes: true }).catch(() => [] as Dirent[])
    const dirs = entries.filter((e) => e.isDirectory()).length
    const files = entries.length - dirs
    return json({ ok: true, folders: dirs, files })
  }

  // ---- rutas (añadir / editar / eliminar)
  if (p === '/api/routes' && req.method === 'POST') {
    const body = (await req.json()) as { name?: string; path?: string }
    const target = String(body.path || '').trim()
    const check = validateRoutePath(target)
    if (!check.ok) return errorJson(check.error)
    const route: Route = {
      id: newId(),
      name: String(body.name || '').trim() || path.basename(target) || 'Ruta',
      path: target,
      enabled: true,
    }
    const next = { ...config, routes: [...config.routes, route] }
    deps.setConfig(next)
    saveConfig(next)
    scanner.invalidate()
    return json({ ok: true, route })
  }

  const routeMatch = p.match(/^\/api\/routes\/([^/]+)$/)
  if (routeMatch) {
    const id = routeMatch[1]!
    const idx = config.routes.findIndex((r) => r.id === id)
    if (idx < 0) return errorJson('Ruta no encontrada', 404)
    if (req.method === 'PATCH') {
      const body = (await req.json()) as Partial<Route>
      const route = { ...config.routes[idx]! }
      if (body.name !== undefined) route.name = String(body.name).trim() || route.name
      if (body.enabled !== undefined) route.enabled = !!body.enabled
      if (body.path !== undefined && String(body.path).trim() !== route.path) {
        const check = validateRoutePath(String(body.path))
        if (!check.ok) return errorJson(check.error)
        route.path = String(body.path).trim()
      }
      const routes = [...config.routes]
      routes[idx] = route
      const next = { ...config, routes }
      deps.setConfig(next)
      saveConfig(next)
      scanner.invalidate()
      return json({ ok: true, route })
    }
    if (req.method === 'DELETE') {
      const routes = config.routes.filter((r) => r.id !== id)
      const next = { ...config, routes }
      deps.setConfig(next)
      saveConfig(next)
      scanner.invalidate()
      return json({ ok: true })
    }
    return errorJson('Método no permitido', 405)
  }

  // ---- biblioteca (escaneo con caché)
  if (p === '/api/scan' || p === '/api/library') {
    const refresh = url.searchParams.get('refresh') === '1' || req.method === 'POST'
    const library = await scanner.getLibrary(refresh)
    if (p === '/api/scan') {
      return json(library)
    }
    // /api/library: lo que consume la app Android
    return json({
      manga: library.manga.map((m) => ({
        title: m.title,
        url: m.url,
        coverUrl: m.coverUrl,
        chapterCount: m.chapterCount,
        latestUpdate: m.latestUpdate,
      })),
    })
  }

  // ---- detalles + capítulos de una serie
  if (p === '/api/manga') {
    const urlPath = url.searchParams.get('url')
    if (!urlPath) return errorJson('Falta el parámetro "url"')
    const withPageCounts = url.searchParams.get('pageCounts') !== '0'
    const details = await scanner.getMangaDetails(urlPath, withPageCounts)
    if (!details) return errorJson('Serie no encontrada (¿ruta deshabilitada o movida?)', 404)
    return json(details)
  }

  // ---- páginas de un capítulo
  if (p === '/api/pages') {
    const urlPath = url.searchParams.get('url')
    if (!urlPath) return errorJson('Falta el parámetro "url"')
    const pages = await scanner.getPages(urlPath)
    if (!pages) return errorJson('Capítulo no encontrado', 404)
    return json({ pages })
  }

  // ---- una página extraída de un .cbz/.zip/.epub
  if (p === '/api/page') {
    const file = url.searchParams.get('file')
    const index = Number(url.searchParams.get('index'))
    if (!file || !Number.isInteger(index) || index < 0) {
      return errorJson('Parámetros "file" e "index" requeridos')
    }
    const resolved = scanner.resolve(file)
    if (!resolved) return errorJson('Archivo no encontrado', 404)
    const images = await listZipImages(resolved.absPath)
    const entry = images[index]
    if (!entry) return errorJson('Página fuera de rango', 404)
    const buf = await extractZipEntry(resolved.absPath, entry)
    return new Response(buf, {
      headers: {
        'content-type': contentTypeOf(entry.name),
        'content-length': String(buf.length),
        'cache-control': 'public, max-age=3600',
      },
    })
  }

  return errorJson('Endpoint desconocido', 404)
}

// ---------------------------------------------------------------------------
// /files/<rutaId>/<...> — archivos estáticos y listados de carpetas
// ---------------------------------------------------------------------------

async function handleFiles(req: Request, url: URL, deps: HttpDeps): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return errorJson('Método no permitido', 405)
  }
  const parsed = parseFileUrl(url.pathname)
  if (!parsed) return new Response('403 — acceso denegado', { status: 403 })

  const route = deps.getConfig().routes.find((r) => r.id === parsed.routeId)
  if (!route) return new Response('404 — ruta no encontrada', { status: 404 })
  if (!route.enabled) return new Response('404 — ruta deshabilitada', { status: 404 })

  const absPath = path.resolve(route.path, ...parsed.segments)
  const root = path.resolve(route.path)
  if (absPath !== root && !absPath.startsWith(root + path.sep)) {
    return new Response('403 — acceso denegado', { status: 403 })
  }

  const st = await stat(absPath).catch(() => null)
  if (!st) return new Response('404 — no existe', { status: 404 })

  // ---- es un archivo: servirlo
  if (st.isFile()) {
    const download = url.searchParams.get('download') === '1'
    const headers: Record<string, string> = {
      'content-type': contentTypeOf(absPath),
      'cache-control': 'public, max-age=60',
    }
    if (download) {
      headers['content-disposition'] =
        `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(absPath))}`
    }
    if (req.method === 'HEAD') {
      return new Response(null, { status: 200, headers: { ...headers, 'content-length': String(st.size) } })
    }
    return new Response(Bun.file(absPath), { headers })
  }

  // ---- es una carpeta: listado (JSON o HTML navegable)
  const names = (await readdir(absPath, { withFileTypes: true }))
    .filter((e) => !e.name.startsWith('.') && e.name.toLowerCase() !== 'thumbs.db')
    .sort((a, b) => naturalCompare(a.name, b.name))

  const prefix = '/files/' + parsed.routeId +
    (parsed.segments.length > 0 ? '/' + parsed.segments.map((s) => encodeURIComponent(s)).join('/') : '')

  if (url.searchParams.get('format') === 'json') {
    const entries = await Promise.all(names.map(async (e) => {
      const s = await stat(path.join(absPath, e.name)).catch(() => null)
      return {
        name: e.name,
        type: e.isDirectory() ? 'dir' : 'file',
        size: s?.size ?? 0,
        mtime: s ? Math.round(s.mtimeMs) : 0,
        url: prefix + '/' + encodeURIComponent(e.name) + (e.isDirectory() ? '/' : ''),
      }
    }))
    return json({ path: prefix, entries })
  }

  const rows = names.map((e) => {
    const href = prefix + '/' + encodeURIComponent(e.name) + (e.isDirectory() ? '/' : '')
    const icon = e.isDirectory() ? 'DIR' : (isImageFile(e.name) ? 'IMG' : 'FILE')
    const cls = e.isDirectory() ? 'dir' : (isImageFile(e.name) ? 'img' : 'file')
    return `<tr class="${cls}"><td><a href="${href}">${escapeHtml(e.name)}${e.isDirectory() ? '/' : ''}</a></td><td class="meta">${icon}</td></tr>`
  }).join('')

  const parent = parsed.segments.length > 0
    ? `<tr><td><a href="${prefix.substring(0, prefix.lastIndexOf('/'))}/">../</a></td><td class="meta">DIR</td></tr>`
    : ''

  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(route.name)} — ${APP_NAME}</title>
<style>
  body{background:#0f1115;color:#e8ecf3;font:15px/1.5 system-ui,sans-serif;margin:0;padding:32px 16px}
  .box{max-width:720px;margin:auto;background:#171a21;border:1px solid #2a3040;border-radius:14px;overflow:hidden}
  h1{font-size:16px;margin:0;padding:14px 18px;border-bottom:1px solid #2a3040;background:#1d212b}
  h1 span{color:#8b94a7;font-weight:400}
  table{width:100%;border-collapse:collapse}
  td{padding:8px 18px;border-top:1px solid #22273600}
  tr:hover td{background:#1d212b}
  a{color:#fb7185;text-decoration:none}
  a:hover{text-decoration:underline}
  .meta{color:#8b94a7;font-size:11px;text-align:right;width:60px}
  tr.dir a{color:#f9a8b4;font-weight:600}
  tr.img a{color:#e8ecf3}
</style></head><body><div class="box">
<h1>${escapeHtml(route.name)} <span>· ${parsed.segments.map(escapeHtml).join(' / ')}</span></h1>
<table>${parent}${rows}</table></div></body></html>`
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
