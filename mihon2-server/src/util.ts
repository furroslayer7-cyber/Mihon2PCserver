/**
 * util.ts — utilidades compartidas del Mihon 2 Server.
 *
 * Todo el servidor tiene CERO dependencias externas: usa únicamente APIs de
 * Bun (Bun.serve, Bun.file) y de Node (node:fs, node:path, node:zlib).
 * Así se puede compilar a un único .exe con `bun build --compile`.
 */
import * as path from 'node:path'

// ---------------------------------------------------------------------------
// Extensiones soportadas
// ---------------------------------------------------------------------------

export const IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'jfif', 'png', 'webp', 'gif', 'avif', 'bmp',
])

/** Archivos comprimidos que el servidor sabe abrir y servir página a página. */
export const ARCHIVE_EXTENSIONS = new Set(['cbz', 'zip', 'epub'])

/** Archivos comprimidos que NO se pueden abrir (se avisa en la interfaz). */
export const UNSUPPORTED_ARCHIVE_EXTENSIONS = new Set(['cbr', 'rar', '7z', 'tar', 'lz4'])

export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

export function isImageFile(name: string): boolean {
  return IMAGE_EXTENSIONS.has(extOf(name))
}

export function isArchiveFile(name: string): boolean {
  return ARCHIVE_EXTENSIONS.has(extOf(name))
}

export function isUnsupportedArchive(name: string): boolean {
  return UNSUPPORTED_ARCHIVE_EXTENSIONS.has(extOf(name))
}

/** Archivos basura que nunca deben aparecer como capítulo ni portada. */
const JUNK_NAMES = new Set(['thumbs.db', 'desktop.ini', '.ds_store', 'desktop.ini.addr'])

export function isJunkFile(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower.startsWith('.')) return true
  return JUNK_NAMES.has(lower)
}

// ---------------------------------------------------------------------------
// Orden natural (1, 2, 10, 11 … en vez de 1, 10, 11, 2 …)
// ---------------------------------------------------------------------------

function tokenize(s: string): (number | string)[] {
  const out: (number | string)[] = []
  let i = 0
  while (i < s.length) {
    if (s[i] >= '0' && s[i] <= '9') {
      let j = i
      while (j < s.length && s[j] >= '0' && s[j] <= '9') j++
      out.push(parseInt(s.slice(i, j), 10))
      i = j
    } else {
      let j = i
      while (j < s.length && (s[j] < '0' || s[j] > '9')) j++
      out.push(s.slice(i, j).toLowerCase())
      i = j
    }
  }
  return out
}

/**
 * Comparador de orden natural. Es la corrección del bug de orden
 * lexicográfico: "página 10" ya no aparece antes que "página 2".
 */
export function naturalCompare(a: string, b: string): number {
  const ta = tokenize(a)
  const tb = tokenize(b)
  const n = Math.min(ta.length, tb.length)
  for (let i = 0; i < n; i++) {
    const xa = ta[i]!
    const xb = tb[i]!
    if (xa === xb) continue
    if (typeof xa === 'number' && typeof xb === 'number') return xa < xb ? -1 : 1
    if (typeof xa === 'number') return -1 // los números van antes que el texto
    if (typeof xb === 'number') return 1
    return xa < xb ? -1 : 1
  }
  return ta.length - tb.length
}

// ---------------------------------------------------------------------------
// Números de capítulo
// ---------------------------------------------------------------------------

/** Extrae el número de capítulo de un nombre ("Capítulo 12.5" → 12.5). */
export function parseChapterNumber(name: string): number {
  const normalize = (s: string) => parseFloat(s.replace(',', '.'))
  const patterns = [
    /(?:cap(?:[ií]tulo)?|chapter|ch|episodio|ep)\.?\s*[-_.: ]*\s*(\d+(?:[.,]\d+)?)/i,
    /^v(?:ol(?:umen)?)?\.?\s*[-_. ]*\s*(\d+(?:[.,]\d+)?)/i,
  ]
  for (const re of patterns) {
    const m = name.match(re)
    if (m?.[1]) return normalize(m[1])
  }
  const m = name.match(/(\d+(?:[.,]\d+)?)\s*$/)
  if (m?.[1]) return normalize(m[1])
  return 0
}

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

/**
 * Construye una URL interna tipo "/files/<routeId>/<segmentos codificados>".
 * Cada segmento se codifica por separado para que espacios, acentos y
 * caracteres japoneses sobrevivan intactos.
 */
export function buildFileUrl(routeId: string, segments: string[]): string {
  return ['/files', routeId, ...segments.map((s) => encodeURIComponent(s))].join('/')
}

export interface ResolvedUrl {
  routeId: string
  /** Segmentos YA decodificados (nombres reales de carpetas/archivos). */
  segments: string[]
}

/** Decodifica "/files/r1/Gatos%20de%20Barrio/Cap%201" en segmentos reales. */
export function parseFileUrl(urlPath: string): ResolvedUrl | null {
  const parts = urlPath.split('/').filter(Boolean)
  if (parts.length < 2 || parts[0] !== 'files') return null
  const routeId = parts[1]!
  const segments: string[] = []
  for (const raw of parts.slice(2)) {
    let seg: string
    try {
      seg = decodeURIComponent(raw)
    } catch {
      return null
    }
    // Protección contra path traversal: nada de "..", "." ni segmentos vacíos.
    if (seg === '..' || seg === '.' || seg === '' || seg.includes('\0') || seg.includes('/')) {
      return null
    }
    segments.push(seg)
  }
  return { routeId, segments }
}

/** Une segmentos a una ruta absoluta segura dentro de root. */
export function joinSafe(root: string, segments: string[]): string | null {
  const abs = path.resolve(root, ...segments)
  const normRoot = path.resolve(root)
  if (abs !== normRoot && !abs.startsWith(normRoot + path.sep)) return null
  return abs
}

// ---------------------------------------------------------------------------
// Content types
// ---------------------------------------------------------------------------

const CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg',
  png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml',
  cbz: 'application/vnd.comicbook+zip', zip: 'application/zip',
  epub: 'application/epub+zip',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  html: 'text/html; charset=utf-8',
}

export function contentTypeOf(name: string): string {
  return CONTENT_TYPES[extOf(name)] ?? 'application/octet-stream'
}

// ---------------------------------------------------------------------------
// Formato de fechas para la interfaz
// ---------------------------------------------------------------------------

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

export function formatDate(ms: number): string {
  if (!ms) return '—'
  return new Date(ms).toLocaleDateString('es', { year: 'numeric', month: 'short', day: 'numeric' })
}
