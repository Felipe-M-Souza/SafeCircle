package expo.modules.avatarmarker

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.Typeface
import android.net.Uri
import android.util.Base64
import com.facebook.drawee.backends.pipeline.Fresco
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Marcador circular do mapa desenhado DIRETO em um bitmap (missão 05.03,
 * Frente A).
 *
 * Por que: no Android/Fabric o react-native-maps transforma a view filha do
 * `Marker` em bitmap por captura (`createDrawable`), e a foto decodifica depois
 * dessa captura. Duas tentativas de forçar a recaptura (PRs #89 e #90) não
 * resolveram no Samsung S26. Aqui não existe captura de view: o JS entrega a
 * foto (o mesmo `data:` URI já autorizado e em memória) e recebe um PNG
 * pronto, que vai na prop `image` do `Marker` — caminho em que a biblioteca usa
 * `BitmapDescriptorFactory.fromBitmap` sem depender de quadros de desenho.
 *
 * Privacidade (ADR 0022): nada vai para disco. A entrada e a saída são `data:`
 * URIs em memória; o Fresco só guarda o PNG no cache de MEMÓRIA (URIs `data:`
 * nunca usam o cache em disco), e [evict] o remove quando o acesso acaba.
 */
class AvatarMarkerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AvatarMarker")

    /** Densidade da tela (px por dp): o JS a inclui na chave do cache. */
    Function("density") {
      val context = appContext.reactContext ?: throw MissingContextException()
      context.resources.displayMetrics.density.toDouble()
    }

    /** Desenha o marcador e devolve `data:image/png;base64,...`. */
    AsyncFunction("render") { options: MarkerOptions ->
      val context = appContext.reactContext ?: throw MissingContextException()
      val density = context.resources.displayMetrics.density
      render(options, density)
    }

    /** Tira PNGs antigos do cache de memória do Fresco (troca, remoção, logout). */
    AsyncFunction("evict") { uris: List<String> ->
      if (!Fresco.hasBeenInitialized()) return@AsyncFunction 0
      val pipeline = Fresco.getImagePipeline()
      for (uri in uris) pipeline.evictFromMemoryCache(Uri.parse(uri))
      uris.size
    }
  }

  private fun render(options: MarkerOptions, density: Float): String {
    val sizeDp = options.sizeDp.coerceIn(16.0, 96.0)
    val borderDp = options.borderDp.coerceIn(0.0, 8.0)
    val paddingDp = options.paddingDp.coerceIn(0.0, 8.0)
    val diameter = (sizeDp * density).roundToInt()
    val padding = (paddingDp * density).roundToInt()
    val border = (borderDp * density).toFloat()
    val canvasSize = diameter + padding * 2

    // ARGB_8888 começa transparente: fora do círculo fica o mapa.
    val output = Bitmap.createBitmap(canvasSize, canvasSize, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(output)
    val center = canvasSize / 2f
    val outerRadius = diameter / 2f
    val innerRadius = max(1f, outerRadius - border)

    val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = parseColor(options.borderColor, Color.GRAY)
      style = Paint.Style.FILL
    }
    if (border > 0f) canvas.drawCircle(center, center, outerRadius, ringPaint)

    val photo = options.photo?.let { decodePhoto(it, (innerRadius * 2).roundToInt()) }
    if (photo != null) {
      try {
        drawPhoto(canvas, photo, center, innerRadius)
      } finally {
        photo.recycle()
      }
    } else {
      drawInitials(canvas, options, center, innerRadius)
    }

    val bytes = ByteArrayOutputStream()
    try {
      output.compress(Bitmap.CompressFormat.PNG, 100, bytes)
    } finally {
      output.recycle()
    }
    return "data:image/png;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
  }

  /** Foto em `cover` (corte central) recortada no círculo interno. */
  private fun drawPhoto(canvas: Canvas, photo: Bitmap, center: Float, radius: Float) {
    val target = radius * 2
    val scale = max(target / photo.width, target / photo.height)
    val matrix = Matrix().apply {
      setScale(scale, scale)
      postTranslate(
        center - photo.width * scale / 2f,
        center - photo.height * scale / 2f,
      )
    }
    val shader = BitmapShader(photo, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
      setLocalMatrix(matrix)
    }
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
      this.shader = shader
    }
    canvas.drawCircle(center, center, radius, paint)
  }

  /** Iniciais centralizadas sobre a cor da pessoa (mesma regra do `Avatar`). */
  private fun drawInitials(canvas: Canvas, options: MarkerOptions, center: Float, radius: Float) {
    val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = parseColor(options.fillColor, Color.DKGRAY)
      style = Paint.Style.FILL
    }
    canvas.drawCircle(center, center, radius, fill)
    val text = options.initials.take(3)
    if (text.isEmpty()) return
    val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = parseColor(options.textColor, Color.WHITE)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      textAlign = Paint.Align.CENTER
      textSize = radius * 0.8f
    }
    val metrics = textPaint.fontMetrics
    val baseline = center - (metrics.ascent + metrics.descent) / 2f
    canvas.drawText(text, center, baseline, textPaint)
  }

  /**
   * Decodifica o `data:` URI com amostragem: a foto tem até 1024 px e o
   * marcador ~150 px, então nunca carrega a imagem inteira na memória.
   * Qualquer falha → `null` (e o marcador mostra as iniciais).
   */
  private fun decodePhoto(dataUri: String, targetPx: Int): Bitmap? {
    val comma = dataUri.indexOf(',')
    if (!dataUri.startsWith("data:image/") || comma < 0) return null
    return try {
      val bytes = Base64.decode(dataUri.substring(comma + 1), Base64.DEFAULT)
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
      var sample = 1
      val smallest = min(bounds.outWidth, bounds.outHeight)
      while (smallest / (sample * 2) >= targetPx) sample *= 2
      val decode = BitmapFactory.Options().apply {
        inSampleSize = sample
        inPreferredConfig = Bitmap.Config.ARGB_8888
      }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decode)
    } catch (_: IllegalArgumentException) {
      null
    } catch (_: OutOfMemoryError) {
      null
    }
  }

  private fun parseColor(value: String, fallback: Int): Int =
    try {
      Color.parseColor(value)
    } catch (_: IllegalArgumentException) {
      fallback
    }
}

class MarkerOptions : Record {
  /** `data:image/...;base64,...` já autorizado, ou `null` (→ iniciais). */
  @Field var photo: String? = null
  @Field var initials: String = ""
  @Field var sizeDp: Double = 44.0
  @Field var borderDp: Double = 3.0
  /** Margem transparente em volta do círculo (o antigo `wrapper` de +4 dp). */
  @Field var paddingDp: Double = 2.0
  @Field var borderColor: String = "#94A3B8"
  @Field var fillColor: String = "#1D4ED8"
  @Field var textColor: String = "#FFFFFF"
}

private class MissingContextException :
  CodedException("ERR_AVATAR_MARKER_CONTEXT", "Contexto Android indisponível.", null)
