package expo.modules.sosshortcuts

import android.app.PendingIntent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * A. Bloco "SafeCircle" nas configurações rápidas.
 *
 * - Desativado no app → o bloco fica indisponível (o sistema não entrega o toque).
 * - Ativado → o toque abre o SafeCircle no fluxo do SOS discreto. NÃO envia alerta:
 *   o envio continua exigindo o gesto e a contagem cancelável dentro do app.
 * - Aparelho bloqueado → `unlockAndRun`: o Android pede o desbloqueio (PIN, digital…)
 *   antes de abrir o app. Nada contorna a tela de bloqueio.
 */
class DiscreetSosTileService : TileService() {
  override fun onTileAdded() {
    SosShortcutStore.setTileAdded(this, true)
  }

  override fun onTileRemoved() {
    SosShortcutStore.setTileAdded(this, false)
  }

  override fun onStartListening() {
    SosShortcutStore.setTileAdded(this, true)
    val tile = qsTile ?: return
    tile.state = if (SosShortcutStore.isEnabled(this)) Tile.STATE_INACTIVE else Tile.STATE_UNAVAILABLE
    tile.updateTile()
  }

  override fun onClick() {
    if (!SosShortcutStore.isEnabled(this)) return
    if (isLocked) {
      unlockAndRun { openDiscreetSos() }
    } else {
      openDiscreetSos()
    }
  }

  private fun openDiscreetSos() {
    val intent = DiscreetSosLink.intent(this, DiscreetSosLink.ORIGIN_TILE)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      val pending = PendingIntent.getActivity(
        this,
        0,
        intent,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
      startActivityAndCollapse(pending)
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(intent)
    }
  }
}
