package eu.kanade.tachiyomi.source.localserver

import android.content.Context
import dev.zacsweers.metro.AppScope
import dev.zacsweers.metro.Inject
import dev.zacsweers.metro.SingleIn
import eu.kanade.tachiyomi.network.GET
import eu.kanade.tachiyomi.source.Source
import eu.kanade.tachiyomi.source.UnmeteredSource
import eu.kanade.tachiyomi.source.model.FilterList
import eu.kanade.tachiyomi.source.model.MangasPage
import eu.kanade.tachiyomi.source.model.Page
import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga
import eu.kanade.tachiyomi.source.model.SMangaUpdate
import eu.kanade.tachiyomi.source.online.HttpSource
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import tachiyomi.core.common.preference.Preference
import tachiyomi.core.common.preference.PreferenceStore
import java.net.URLEncoder

/**
 * Fuente que lee series desde el **Mihon 2 Server** que corre en la PC del usuario.
 *
 * El servidor es la aplicación "Mihon 2 Server" (mihon2-server) incluida en este
 * repositorio: un único ejecutable sin dependencias que expone una API JSON:
 *
 *   GET /api/library            → todas las series (título, url, portada, nº capítulos)
 *   GET /api/manga?url=…        → detalles de una serie + su lista de capítulos
 *   GET /api/pages?url=…        → páginas de un capítulo (¡también dentro de .cbz/.zip/.epub!)
 *
 * Ventajas sobre la versión anterior (que scrapeaba HTML de `python -m http.server`):
 *
 *   1. Los capítulos .cbz/.zip/.epub se abren PÁGINA A PÁGINA: el servidor extrae
 *      cada imagen bajo demanda y el lector las recibe como páginas normales.
 *      (Antes el archivo entero se entregaba como una única "página" y no se abría.)
 *   2. Orden natural garantizado por el servidor: página 2 antes que la 10.
 *      (Antes se ordenaban alfabéticamente: 1, 10, 11, 2…)
 *   3. Portadas en cualquier formato (cover.jpg/png/webp, portada.*, folder.*,
 *      poster.*) detectadas por el servidor al escanear.
 *   4. Números de capítulo y fechas (fecha de modificación del archivo) incluidos.
 *
 * La URL del servidor se configura desde Ajustes > Avanzado > "Servidor local".
 * Requiere el programa "Mihon 2 Server" ejecutándose en la PC (misma red WiFi).
 */
@Inject
@SingleIn(AppScope::class)
class LocalServerSource(
    private val context: Context,
    preferenceStore: PreferenceStore,
) : HttpSource(), Source, UnmeteredSource {

    /**
     * Preferencia con la URL del servidor HTTP local de la PC.
     * Se configura desde Ajustes > Avanzado > "Servidor local".
     *
     * Se lee en vivo (getter) en [baseUrl], así que cambiarla desde la UI aplica
     * sin reiniciar la app.
     */
    val serverUrlPref: Preference<String> =
        preferenceStore.getString(URL_KEY, URL_DEFAULT)

    /** URL base del Mihon 2 Server (sin barra final). */
    override val baseUrl: String
        get() = serverUrlPref.get().trimEnd('/')

    override val name: String = "Servidor Local PC"

    override val lang: String = "es"

    override val supportsLatest: Boolean = true

    /**
     * ID fijo y positivo. Debe ser único entre todas las fuentes instaladas.
     * Lo fijamos manualmente para poder registrarlo en AndroidSourceManager.
     */
    override val id: Long = 9876543210L

    companion object {
        const val ID = 9876543210L

        // Clave y valor por defecto de la preferencia de URL del servidor.
        // Se reutilizan desde LocalServerPreferences (módulo app) para que el
        // ajuste de UI y el source lean/escriban la misma clave.
        const val URL_KEY = "local_server_url"
        const val URL_DEFAULT = "http://192.168.1.104:8080"
    }

    // ------------------------------------------------------------------
    // Listado de series
    // ------------------------------------------------------------------

    /** Entrada de biblioteca devuelta por /api/library. */
    private data class LibraryEntry(val manga: SManga, val latestUpdate: Long)

    private suspend fun fetchLibrary(): List<LibraryEntry> {
        val data = fetchJson("/api/library")
        val arr: JSONArray = data.getJSONArray("manga")
        return (0 until arr.length()).map { i ->
            val obj = arr.getJSONObject(i)
            LibraryEntry(
                manga = SManga.create().apply {
                    title = obj.getString("title")
                    url = obj.getString("url")
                    thumbnail_url = obj.optString("coverUrl")
                        .takeIf { it.isNotBlank() }
                        ?.let { baseUrl + it }
                },
                latestUpdate = obj.optLong("latestUpdate", 0L),
            )
        }
    }

    override suspend fun getPopularManga(page: Int): MangasPage =
        libraryPage(fetchLibrary().sortedBy { it.manga.title.lowercase() }, page)

    override suspend fun getLatestUpdates(page: Int): MangasPage =
        libraryPage(fetchLibrary().sortedByDescending { it.latestUpdate }, page)

    override suspend fun getSearchManga(
        page: Int,
        query: String,
        filters: FilterList,
    ): MangasPage = libraryPage(
        fetchLibrary().filter { query.isBlank() || it.manga.title.contains(query, ignoreCase = true) },
        page,
    )

    private fun libraryPage(entries: List<LibraryEntry>, page: Int): MangasPage =
        if (page == 1) MangasPage(entries.map { it.manga }, false)
        else MangasPage(emptyList(), false)

    // ------------------------------------------------------------------
    // Detalles + lista de capítulos
    // ------------------------------------------------------------------

    override suspend fun getMangaUpdate(
        manga: SManga,
        chapters: List<SChapter>,
        fetchDetails: Boolean,
        fetchChapters: Boolean,
    ): SMangaUpdate {
        val data = fetchJson("/api/manga?url=${enc(manga.url)}&pageCounts=0")

        if (fetchDetails) {
            data.optString("title").takeIf { it.isNotBlank() }?.let { manga.title = it }
            data.optString("coverUrl").takeIf { it.isNotBlank() }?.let { manga.thumbnail_url = baseUrl + it }
            manga.description = data.optString("description")
            manga.author = data.optString("author")
            manga.artist = data.optString("artist")
            manga.genre = data.optString("genre")
            manga.status = data.optInt("status", SManga.UNKNOWN)
            manga.initialized = true
        }

        val newChapters = if (fetchChapters) {
            val arr = data.optJSONArray("chapters") ?: JSONArray()
            (0 until arr.length()).map { i ->
                val c = arr.getJSONObject(i)
                SChapter.create().apply {
                    url = c.getString("url")
                    name = c.getString("name")
                    chapter_number = c.optDouble("number", 0.0).toFloat()
                    date_upload = c.optLong("dateUpload", 0L)
                    scanlator = c.optString("scanlator").takeIf { it.isNotBlank() }
                }
            }.reversed() // el más reciente arriba, como esperan las fuentes online
        } else {
            chapters
        }

        return SMangaUpdate(manga, newChapters)
    }

    // ------------------------------------------------------------------
    // Páginas de un capítulo
    // ------------------------------------------------------------------

    /**
     * El servidor responde con la lista de páginas de CUALQUIER tipo de capítulo:
     * carpeta con imágenes sueltas (URLs directas /files/…) o archivo comprimido
     * (.cbz/.zip/.epub, servidas como /api/page?file=…&index=N). El lector las
     * descarga igual que las de cualquier fuente online.
     */
    override suspend fun getPageList(chapter: SChapter): List<Page> {
        val data = fetchJson("/api/pages?url=${enc(chapter.url)}")
        val arr: JSONArray = data.getJSONArray("pages")
        return (0 until arr.length()).map { i ->
            Page(i, "", baseUrl + arr.getString(i))
        }
    }

    override fun getFilterList(): FilterList = FilterList()

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /** URL base sin barra final. */
    private val root: String get() = baseUrl

    /** Codifica un valor para usarlo como parámetro de query (?url=…). */
    private fun enc(s: String): String =
        URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    /** GET a la API JSON del Mihon 2 Server y parseo del cuerpo como JSONObject. */
    private suspend fun fetchJson(pathAndQuery: String): JSONObject {
        val url = root + pathAndQuery
        val response: Response = client.newCall(GET(url, headers)).execute()
        try {
            if (!response.isSuccessful) {
                throw Exception(
                    "Error HTTP ${response.code} del servidor local. " +
                        "¿Está ejecutándose Mihon 2 Server y tu teléfono en el mismo WiFi? ($url)",
                )
            }
            return JSONObject(response.body.string())
        } finally {
            response.close()
        }
    }
}
