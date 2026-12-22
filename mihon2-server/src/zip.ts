/**
 * zip.ts — lector de archivos ZIP / CBZ / EPUB con acceso aleatorio.
 *
 * Esto es lo que permite servir los .cbz/.zip/.epub página a página:
 * en vez de descargar el archivo entero, se lee el "central directory"
 * (el índice al final de todo ZIP) y luego se descomprime SOLO la página
 * pedida, leyendo del disco únicamente los bytes de esa página.
 *
 * Cero dependencias: usa node:zlib (incluido en Bun) y Bun.file.
 */
import { inflateRawSync } from 'node:zlib'
import { extOf, isImageFile, isJunkFile, naturalCompare } from './util'

export interface ZipEntry {
  name: string
  isDir: boolean
  method: number
  compSize: number
  uncompSize: number
  localOffset: number
  encrypted: boolean
  zip64: boolean
}

interface CacheSlot {
  mtimeMs: number
  size: number
  entries: ZipEntry[]
}

/** Caché LRU de índices ZIP (clave: ruta + fecha de modificación). */
const entryCache = new Map<string, CacheSlot>()
const CACHE_MAX = 64

const EOCD_SIG = 0x06054b50
const CD_ENTRY_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50

async function statOf(p: string): Promise<{ mtimeMs: number; size: number }> {
  const f = Bun.file(p)
  return { mtimeMs: (await f.stat()).mtimeMs, size: f.size }
}

/** Lee y parsea el central directory de un ZIP. */
export async function listZipEntries(p: string): Promise<ZipEntry[]> {
  const { mtimeMs, size } = await statOf(p)
  const cacheKey = p
  const cached = entryCache.get(cacheKey)
  if (cached && cached.mtimeMs === mtimeMs) {
    // refresca posición LRU
    entryCache.delete(cacheKey)
    entryCache.set(cacheKey, cached)
    return cached.entries
  }

  const file = Bun.file(p)
  // El EOCD vive al final; el comentario puede medir hasta 65535 bytes.
  const tailLen = Math.min(size, 66_000)
  const tail = new Uint8Array(await file.slice(size - tailLen, size).arrayBuffer())

  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (
      tail[i] === 0x50 && tail[i + 1] === 0x4b &&
      tail[i + 2] === 0x05 && tail[i + 3] === 0x06
    ) {
      const commentLen = tail[i + 20]! | (tail[i + 21]! << 8)
      if (i + 22 + commentLen === tail.length) { eocd = i; break }
    }
  }
  if (eocd < 0) throw new Error('No es un ZIP válido (falta el índice)')

  const eocdView = new DataView(tail.buffer, tail.byteOffset + eocd)
  const cdSize = eocdView.getUint32(12, true)
  const cdOffset = eocdView.getUint32(16, true)
  if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('ZIP64 no soportado (archivo demasiado grande)')
  }

  // Algunos ZIP tienen datos pegados al principio (self-extractors, etc.):
  const eocdAbsPos = size - tailLen + eocd
  const shift = cdOffset + cdSize !== eocdAbsPos ? eocdAbsPos - (cdOffset + cdSize) : 0

  const cd = new Uint8Array(await file.slice(cdOffset + shift, cdOffset + shift + cdSize).arrayBuffer())
  const view = new DataView(cd.buffer, cd.byteOffset)

  const entries: ZipEntry[] = []
  let pos = 0
  while (pos + 46 <= cd.length) {
    if (view.getUint32(pos, true) !== CD_ENTRY_SIG) break
    const flags = view.getUint16(pos + 8, true)
    const method = view.getUint16(pos + 10, true)
    const compSize = view.getUint32(pos + 20, true)
    const uncompSize = view.getUint32(pos + 24, true)
    const nameLen = view.getUint16(pos + 28, true)
    const extraLen = view.getUint16(pos + 30, true)
    const commentLen = view.getUint16(pos + 32, true)
    const localOffset = view.getUint32(pos + 42, true)
    const name = new TextDecoder().decode(cd.subarray(pos + 46, pos + 46 + nameLen))
    const zip64 = compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff
    entries.push({
      name,
      isDir: name.endsWith('/') || (nameLen > 0 && name.endsWith('\\')),
      method,
      compSize,
      uncompSize,
      localOffset: localOffset + shift,
      encrypted: (flags & 0x1) !== 0,
      zip64,
    })
    pos += 46 + nameLen + extraLen + commentLen
  }

  entryCache.set(cacheKey, { mtimeMs, size, entries })
  if (entryCache.size > CACHE_MAX) {
    const oldest = entryCache.keys().next().value
    if (oldest) entryCache.delete(oldest)
  }
  return entries
}

/** Descomprime UNA entrada concreta del ZIP (solo lee sus bytes del disco). */
export async function extractZipEntry(p: string, entry: ZipEntry): Promise<Buffer> {
  if (entry.encrypted) throw new Error(`La entrada "${entry.name}" está cifrada`)
  if (entry.zip64) throw new Error(`La entrada "${entry.name}" usa ZIP64 (no soportado)`)
  if (entry.method !== 0 && entry.method !== 8) {
    throw new Error(`Compresión no soportada (método ${entry.method}) en "${entry.name}"`)
  }
  const file = Bun.file(p)
  const header = new Uint8Array(await file.slice(entry.localOffset, entry.localOffset + 30).arrayBuffer())
  const hv = new DataView(header.buffer, header.byteOffset)
  if (hv.getUint32(0, true) !== LOCAL_SIG) throw new Error('ZIP corrupto (cabecera local inválida)')
  const nameLen = hv.getUint16(26, true)
  const extraLen = hv.getUint16(28, true)
  const dataStart = entry.localOffset + 30 + nameLen + extraLen
  const raw = new Uint8Array(await file.slice(dataStart, dataStart + entry.compSize).arrayBuffer())
  if (entry.method === 0) return Buffer.from(raw)
  return inflateRawSync(raw)
}

/** Páginas de imagen dentro de un ZIP/CBZ/EPUB, en orden natural. */
export async function listZipImages(p: string): Promise<ZipEntry[]> {
  const entries = await listZipEntries(p)
  return entries
    .filter((e) => {
      if (e.isDir || e.encrypted || e.zip64) return false
      const clean = e.name.replace(/\\/g, '/')
      if (isJunkFile(pathBasename(clean))) return false
      if (clean.includes('__MACOSX')) return false
      // En EPUB los recursos reales están fuera de META-INF
      if (extOf(p) === 'epub' && clean.toUpperCase().startsWith('META-INF/')) return false
      return isImageFile(clean)
    })
    .sort((a, b) => naturalCompare(a.name, b.name))
}

function pathBasename(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? p : p.slice(i + 1)
}
