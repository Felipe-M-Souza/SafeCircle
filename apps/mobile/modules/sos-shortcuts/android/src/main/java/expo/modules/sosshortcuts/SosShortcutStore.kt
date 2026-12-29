package expo.modules.sosshortcuts

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri

/**
 * Estado local dos atalhos (não é segredo): "atalhos ativados" e "bloco adicionado".
 * Nada sai do aparelho. Desligado por padrão — só o app (com consentimento explícito
 * na tela de configuração) liga.
 */
internal object SosShortcutStore {
  private const val FILE = "safecircle.sos_shortcuts"
  private const val KEY_ENABLED = "enabled"
  private const val KEY_TILE_ADDED = "tile_added"

  private fun prefs(context: Context): SharedPreferences =
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

  fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

  fun setEnabled(context: Context, enabled: Boolean) {
    prefs(context).edit().putBoolean(KEY_ENABLED, enabled).apply()
  }

  /** `null` = o sistema ainda não informou (nem todo fabricante chama onTileAdded). */
  fun tileAdded(context: Context): Boolean? =
    if (prefs(context).contains(KEY_TILE_ADDED)) prefs(context).getBoolean(KEY_TILE_ADDED, false) else null

  fun setTileAdded(context: Context, added: Boolean) {
    prefs(context).edit().putBoolean(KEY_TILE_ADDED, added).apply()
  }
}

/**
 * Todas as entradas (bloco, atalho do ícone, botão lateral) convergem para o MESMO link
 * interno, tratado pelo app como qualquer abertura: o app abre o fluxo do SOS discreto e
 * o envio continua exigindo o gesto + contagem cancelável. Nenhuma entrada envia nada.
 */
internal object DiscreetSosLink {
  const val ORIGIN_TILE = "configuracoes-rapidas"
  const val ORIGIN_SHORTCUT = "atalho-icone"
  const val ORIGIN_SIDE_KEY = "botao-lateral"

  fun intent(context: Context, origin: String): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse("safecircle://sos-discreto?origem=$origin")).apply {
      setPackage(context.packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
}
