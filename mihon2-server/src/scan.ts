/**
 * scan.ts — escáner de la biblioteca de manga.
 *
 * Detecta automáticamente la estructura de cada ruta:
 *
 *   Biblioteca:                Serie única:            Capítulos sueltos:
 *   Manga/                     One Piece/              MiCarpeta/
 *     One Piece/                 cover.jpg               001.jpg
 *       cover.jpg                c001/ (imágenes)        002.jpg
 *       c001/ (imágenes)         v02.cbz
 *       v01.cbz
 *
 *   También soporta volúmenes anidados:
 *     One Piece/Tomo 01/Capítulo 3/...  →  capítulo "Tomo 01 - Capítulo 3"
 *
 * Y los archivos .cbz/.zip/.epub se abren y se sirven PÁGINA A PÁGINA.
 */
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import type { Config, Route } from './config'
import {
  buildFileUrl, isArchiveFile, isImageFile, isJunkFile, isUnsupportedArchive,
  joinSafe, naturalCompare, parseChapterNumber, parseFileUrl,
} from './util'
import { listZipImages } from './zip'

// ---------------------------------------------------------------------------
// Modelos
// ---------------------------------------------------------------------------

export interface MangaInfo {
  title: string
  /** URL interna tipo /files/<route>/<serie> (segmentos ya codificados). */
  url: string
  coverUrl: string | null
  chapterCount: number
  latestUpdate: number
  routeId: string
}

export interface ChapterInfo {
  name: string
  number: number
  url: string
  dateUpload: number
  isArchive: boolean
  pageCount?: number
}

export interface RouteScan {
  routeId: string
  routeName: string
  manga: MangaInfo[]
  error?: string
  warnings: string[]
}

export interface LibraryResult {
  routes: RouteScan[]
  manga: MangaInfo[]
  scannedAt: number
}

export interface MangaDetails {
  title: string
  url: string
  coverUrl: string | null
  description: string
  author: string
  artist: string
  genre: string
  status: number
  chapters: ChapterInfo[]
}

// ---------------------------------------------------------------------------
// Helpers de sistema de archivos
// ---------------------------------------------------------------------------

interface DirEntry {
  name: string
  isDir: boolean
}

async function listDir(p: string): Promise<DirEntry[]> {
  try {
    const entries = await fsp.readdir(p, { withFileTypes: true })
    return entries
      .filter((e) => !isJunkFile(e.name))
      .map((e) => ({ name: e.name, isDir: e.isDirectory() }))
      .sort((a, b) => naturalCompare(a.name, b.name))
  } catch {
    return []
  }
}

async function mtimeOf(p: string): Promise<number> {
  try {
    return Math.round((await fsp.stat(p)).mtimeMs)
  } catch {
    return 0
  }
}

async function dirHasImages(p: string): Promise<boolean> {
  for (const e of await listDir(p)) {
    if (!e.isDir && isImageFile(e.name)) return true
  }
  return false
}

/** ¿Contiene capítulos directamente (subcarpetas con imágenes o archivos comprimidos)? */
async function dirContainsChapters(p: string): Promise<boolean> {
  for (const e of await listDir(p)) {
    if (!e.isDir && isArchiveFile(e.name)) return true
    if (e.isDir && (await dirHasImages(path.join(p, e.name)))) return true
  }
  return false
}

const COVER_PATTERN = /^(cover|portada|folder|poster|front)\.(jpe?g|png|webp|avif|gif)$/i
const COVER_PRIORITY = ['cover', 'portada', 'folder', 'poster', 'front']

/** Busca portada: cover.jpg/png/webp, portada.*, folder.*, poster.*, front.* */
function pickCover(files: string[]): string | null {
  const covers = files.filter((f) => COVER_PATTERN.test(f))
  if (covers.length === 0) return null
  covers.sort((a, b) => {
    const ra = COVER_PRIORITY.indexOf(a.split('.')[0]!.toLowerCase())
    const rb = COVER_PRIORITY.indexOf(b.split('.')[0]!.toLowerCase())
    if (ra !== rb) return ra - rb
    return a.localeCompare(b)
  })
  return covers[0]!
}

// ---------------------------------------------------------------------------
// Escáner de capítulos
// ---------------------------------------------------------------------------

async function scanChapters(
  folder: string,
  routeId: string,
  segments: string[],
  prefix: string,
  depth: number,
  warnings: string[],
): Promise<{ chapters: Omit<ChapterInfo, 'pageCount'>[]; looseImages: number }> {
  const chapters: Omit<ChapterInfo, 'pageCount'>[] = []
  let looseImages = 0
  const entries = await listDir(folder)

  for (const e of entries) {
    const abs = path.join(folder, e.name)
    if (e.isDir) {
      if (await dirHasImages(abs)) {
        // Carpeta de capítulo normal (imágenes dentro)
        chapters.push({
          name: prefix + e.name,
          number: parseChapterNumber(prefix + e.name),
          url: buildFileUrl(routeId, [...segments, e.name]),
          dateUpload: await mtimeOf(abs),
          isArchive: false,
        })
      } else if (depth < 2 && (await dirContainsChapters(abs))) {
        // Volumen: "Tomo 01/Capítulo 3" → "Tomo 01 - Capítulo 3"
        const nested = await scanChapters(
          abs, routeId, [...segments, e.name], prefix + e.name + ' - ', depth + 1, warnings,
        )
        chapters.push(...nested.chapters)
        looseImages += nested.looseImages
      }
    } else if (isArchiveFile(e.name)) {
      chapters.push({
        name: prefix + e.name,
        number: parseChapterNumber(prefix + e.name.replace(/\.(cbz|zip|epub)$/i, '')),
        url: buildFileUrl(routeId, [...segments, e.name]),
        dateUpload: await mtimeOf(abs),
        isArchive: true,
      })
    } else if (isUnsupportedArchive(e.name)) {
      warnings.push(
        `"${e.name}" usa un formato no soportado (${path.extname(e.name)}). Conviértelo a .cbz o .zip.`,
      )
    } else if (isImageFile(e.name)) {
      looseImages++
    }
    // El resto (portadas, .txt, .nfo…) se ignora aquí.
  }

  chapters.sort((a, b) => naturalCompare(a.name, b.name))
  return { chapters, looseImages }
}

// ---------------------------------------------------------------------------
// Escáner de una serie
// ---------------------------------------------------------------------------

async function scanMangaFolder(
  routeId: string,
  folder: string,
  title: string,
  segments: string[],
  warnings: string[],
): Promise<MangaInfo> {
  const entries = await listDir(folder)
  const files = entries.filter((e) => !e.isDir).map((e) => e.name)
  const cover = pickCover(files)

  const { chapters, looseImages } = await scanChapters(folder, routeId, segments, '', 0, warnings)
  if (chapters.length === 0 && looseImages > 0) {
    // Carpeta con imágenes sueltas = un único capítulo
    chapters.push({
      name: 'Capítulo único',
      number: 1,
      url: buildFileUrl(routeId, segments),
      dateUpload: await mtimeOf(folder),
      isArchive: false,
    })
  }

  let latestUpdate = 0
  for (const c of chapters) if (c.dateUpload > latestUpdate) latestUpdate = c.dateUpload

  return {
    title,
    url: buildFileUrl(routeId, segments),
    coverUrl: cover ? buildFileUrl(routeId, [...segments, cover]) : null,
    chapterCount: chapters.length,
    latestUpdate,
    routeId,
  }
}

/** Serie completa en un solo archivo comprimido (raíz de la ruta). */
async function scanArchiveManga(routeId: string, abs: string, name: string): Promise<MangaInfo> {
  const base = name.replace(/\.(cbz|zip|epub)$/i, '')
  return {
    title: base,
    url: buildFileUrl(routeId, [name]),
    coverUrl: null,
    chapterCount: 1,
    latestUpdate: await mtimeOf(abs),
    routeId,
  }
}

// ---------------------------------------------------------------------------
// Escáner de una ruta
// ---------------------------------------------------------------------------

export async function scanRoute(route: Route): Promise<RouteScan> {
  const result: RouteScan = {
    routeId: route.id,
    routeName: route.name,
    manga: [],
    warnings: [],
  }
  let root: string
  try {
    const stat = await fsp.stat(route.path)
    if (!stat.isDirectory()) throw new Error('no es una carpeta')
    root = path.resolve(route.path)
  } catch {
    result.error = `No puedo acceder a "${route.path}"`
    return result
  }

  const entries = await listDir(root)
  const dirs = entries.filter((e) => e.isDir)
  const archives = entries.filter((e) => !e.isDir && isArchiveFile(e.name))

  // ¿Algún hijo parece una SERIE (contiene capítulos dentro)?
  const candidates: string[] = []
  for (const d of dirs) {
    if (await dirContainsChapters(path.join(root, d.name))) candidates.push(d.name)
  }

  if (candidates.length > 0) {
    // MODO BIBLIOTECA: cada subcarpeta es una serie.
    for (const d of dirs) {
      const manga = await scanMangaFolder(
        route.id, path.join(root, d.name), d.name, [d.name], result.warnings,
      )
      result.manga.push(manga)
    }
    for (const a of archives) {
      result.manga.push(await scanArchiveManga(route.id, path.join(root, a.name), a.name))
    }
  } else {
    // MODO SERIE ÚNICA: la propia ruta es una serie.
    const manga = await scanMangaFolder(route.id, root, route.name, [], result.warnings)
    result.manga.push(manga)
  }

  result.manga.sort((a, b) => a.title.localeCompare(b.title, 'es', { sensitivity: 'base' }))
  return result
}

// ---------------------------------------------------------------------------
// Servicio con caché
// ---------------------------------------------------------------------------

const LIBRARY_TTL_MS = 30_000

export class Scanner {
  private cache: LibraryResult | null = null
  private scanning: Promise<LibraryResult> | null = null

  constructor(private getConfig: () => Config) {}

  invalidate(): void {
    this.cache = null
  }

  async getLibrary(force = false): Promise<LibraryResult> {
    if (!force && this.cache && Date.now() - this.cache.scannedAt < LIBRARY_TTL_MS) {
      return this.cache
    }
    if (this.scanning) return this.scanning
    this.scanning = (async () => {
      const routes: RouteScan[] = []
      for (const route of this.getConfig().routes) {
        if (!route.enabled) continue
        routes.push(await scanRoute(route))
      }
      const result: LibraryResult = {
        routes,
        manga: routes.flatMap((r) => r.manga),
        scannedAt: Date.now(),
      }
      this.cache = result
      this.scanning = null
      return result
    })()
    return this.scanning
  }

  /** Resuelve una URL interna (/files/…) contra la configuración actual. */
  resolve(urlPath: string): { route: Route; absPath: string; segments: string[] } | null {
    const parsed = parseFileUrl(urlPath)
    if (!parsed) return null
    const route = this.getConfig().routes.find((r) => r.id === parsed.routeId && r.enabled)
    if (!route) return null
    const absPath = joinSafe(route.path, parsed.segments)
    if (!absPath) return null
    return { route, absPath, segments: parsed.segments }
  }

  /** Detalles + capítulos de una serie (siempre fresco, sin caché). */
  async getMangaDetails(urlPath: string, withPageCounts: boolean): Promise<MangaDetails | null> {
    const resolved = this.resolve(urlPath)
    if (!resolved) return null
    const { route, absPath, segments } = resolved
    const stat = await fsp.stat(absPath).catch(() => null)
    if (!stat) return null

    // Serie = un único archivo comprimido
    if (stat.isFile()) {
      const title = segments[segments.length - 1]!.replace(/\.(cbz|zip|epub)$/i, '')
      const images = await listZipImages(absPath).catch(() => [])
      return {
        title,
        url: urlPath,
        coverUrl: null,
        description: `Serie completa en un archivo (${images.length} páginas) · servida desde ${route.name}`,
        author: '', artist: '', genre: '', status: 0,
        chapters: [{
          name: title,
          number: parseChapterNumber(title) || 1,
          url: urlPath,
          dateUpload: Math.round(stat.mtimeMs),
          isArchive: true,
          pageCount: withPageCounts ? images.length : undefined,
        }],
      }
    }

    // Serie = carpeta
    const title = segments.length > 0 ? segments[segments.length - 1]! : route.name
    const entries = await listDir(absPath)
    const files = entries.filter((e) => !e.isDir).map((e) => e.name)
    const cover = pickCover(files)

    const warnings: string[] = []
    const { chapters, looseImages } = await scanChapters(absPath, route.id, segments, '', 0, warnings)
    if (chapters.length === 0 && looseImages > 0) {
      chapters.push({
        name: 'Capítulo único',
        number: 1,
        url: urlPath,
        dateUpload: Math.round(stat.mtimeMs),
        isArchive: false,
      })
    }

    const details: MangaDetails = {
      title,
      url: urlPath,
      coverUrl: cover ? buildFileUrl(route.id, [...segments, cover]) : null,
      description: '',
      author: '', artist: '', genre: '', status: 0,
      chapters: [],
    }

    if (withPageCounts) {
      for (const ch of chapters) {
        ch.pageCount = await this.countPages(ch)
      }
      const totalPages = chapters.reduce((n, c) => n + (c.pageCount ?? 0), 0)
      details.description =
        `${chapters.length} capítulo(s) · ${totalPages} páginas · servido desde "${route.name}" en tu PC`
    } else {
      details.description = `${chapters.length} capítulo(s) · servido desde "${route.name}" en tu PC`
    }

    // details.json opcional con metadatos curados por el usuario
    await mergeDetailsJson(absPath, details)

    details.chapters = chapters.map((c) => ({ ...c }))
    return details
  }

  private async countPages(ch: Omit<ChapterInfo, 'pageCount'>): Promise<number> {
    const resolved = this.resolve(ch.url)
    if (!resolved) return 0
    if (ch.isArchive) {
      const images = await listZipImages(resolved.absPath).catch(() => [])
      return images.length
    }
    const entries = await listDir(resolved.absPath)
    return entries.filter((e) => !e.isDir && isImageFile(e.name)).length
  }

  /**
   * Páginas de un capítulo:
   *  - carpeta  → URLs directas /files/…/imagen.jpg (orden natural)
   *  - comprimido → URLs /api/page?file=…&index=N (extraídas al vuelo)
   */
  async getPages(chapterUrlPath: string): Promise<string[] | null> {
    const resolved = this.resolve(chapterUrlPath)
    if (!resolved) return null
    const stat = await fsp.stat(resolved.absPath).catch(() => null)
    if (!stat) return null

    if (stat.isFile()) {
      const images = await listZipImages(resolved.absPath).catch(() => [])
      const file = encodeURIComponent(chapterUrlPath)
      return images.map((_, i) => `/api/page?file=${file}&index=${i}`)
    }

    const entries = await listDir(resolved.absPath)
    return entries
      .filter((e) => !e.isDir && isImageFile(e.name))
      .sort((a, b) => naturalCompare(a.name, b.name))
      .map((e) => buildFileUrl(resolved.route.id, [...resolved.segments, e.name]))
  }
}

/** Lee details.json de la carpeta de la serie (metadatos opcionales). */
async function mergeDetailsJson(folder: string, details: MangaDetails): Promise<void> {
  const file = path.join(folder, 'details.json')
  let raw: string
  try {
    raw = await fsp.readFile(file, 'utf-8')
  } catch {
    return
  }
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
    if (str(obj.title)) details.title = str(obj.title)!
    if (str(obj.author)) details.author = str(obj.author)!
    if (str(obj.artist)) details.artist = str(obj.artist)!
    if (str(obj.description)) details.description = str(obj.description)!
    if (typeof obj.genre === 'string' && obj.genre.trim()) details.genre = obj.genre.trim()
    if (Array.isArray(obj.genre)) {
      const g = obj.genre.filter((x) => typeof x === 'string' && x.trim()).join(', ')
      if (g) details.genre = g
    }
    const statusMap: Record<string, number> = {
      ongoing: 1, publishing: 1, completed: 2, finished: 2, licensed: 3,
      publishing_finished: 4, cancelled: 5, on_hiatus: 6, hiatus: 6,
    }
    if (typeof obj.status === 'string') {
      details.status = statusMap[obj.status.toLowerCase()] ?? 0
    } else if (typeof obj.status === 'number') {
      details.status = obj.status
    }
  } catch {
    // details.json malformado: se ignora silenciosamente
  }
}
