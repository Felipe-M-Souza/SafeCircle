package expo.modules.sosshortcuts

import android.app.StatusBarManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.TileService
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Atalhos do SOS discreto (missão 05.02): bloco das configurações rápidas, atalho do ícone
 * e entrada para o botão lateral. Só APIs públicas do Android, nenhuma permissão nova,
 * nada de AccessibilityService, áudio, root ou APIs privadas.
 */
class SosShortcutsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val tileComponent: ComponentName
    get() = ComponentName(context, DiscreetSosTileService::class.java)

  private val launcherComponent: ComponentName
    get() = ComponentName(context, ShortcutLauncherActivity::class.java)

  override fun definition() = ModuleDefinition {
    Name("SosShortcuts")

    Function("getStatus") {
      val ctx = context
      mapOf(
        "enabled" to SosShortcutStore.isEnabled(ctx),
        "sdkInt" to Build.VERSION.SDK_INT,
        "manufacturer" to Build.MANUFACTURER.lowercase(),
        "tileSupported" to true,
        "tileAdded" to SosShortcutStore.tileAdded(ctx),
        "canRequestAddTile" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU),
        "pinShortcutSupported" to ShortcutManagerCompat.isRequestPinShortcutSupported(ctx),
        "sideKeyEntryEnabled" to isLauncherEntryEnabled(ctx),
      )
    }

    /** Liga/desliga TODAS as entradas nativas juntas (consentimento único no app). */
    Function("setEnabled") { enabled: Boolean ->
      val ctx = context
      SosShortcutStore.setEnabled(ctx, enabled)
      if (enabled) {
        ShortcutManagerCompat.enableShortcuts(ctx, listOf(shortcut(ctx)))
        ShortcutManagerCompat.pushDynamicShortcut(ctx, shortcut(ctx))
      } else {
        ShortcutManagerCompat.removeDynamicShortcuts(ctx, listOf(SHORTCUT_ID))
        // Também desativa o atalho que o usuário tenha fixado na tela inicial.
        ShortcutManagerCompat.disableShortcuts(ctx, listOf(SHORTCUT_ID), null)
        setLauncherEntry(ctx, false)
      }
      TileService.requestListeningState(ctx, tileComponent)
    }

    /** Android 13+: o próprio sistema pergunta se o usuário quer adicionar o bloco. */
    AsyncFunction("requestAddTile") { promise: Promise ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
        promise.resolve("unsupported")
        return@AsyncFunction
      }
      val ctx = context
      val manager = ctx.getSystemService(StatusBarManager::class.java)
      if (manager == null) {
        promise.resolve("unsupported")
        return@AsyncFunction
      }
      manager.requestAddTileService(
        tileComponent,
        ctx.getString(R.string.sc_tile_label),
        Icon.createWithResource(ctx, R.drawable.sc_tile_icon),
        ContextCompat.getMainExecutor(ctx),
      ) { result ->
        when (result) {
          StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED -> {
            SosShortcutStore.setTileAdded(ctx, true)
            promise.resolve("added")
          }
          StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED -> {
            SosShortcutStore.setTileAdded(ctx, true)
            promise.resolve("already")
          }
          StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED -> promise.resolve("declined")
          else -> promise.resolve("error")
        }
      }
    }

    /** Pede ao inicializador para fixar o atalho na tela inicial (o usuário confirma). */
    Function("requestPinShortcut") {
      val ctx = context
      if (!SosShortcutStore.isEnabled(ctx)) return@Function false
      ShortcutManagerCompat.requestPinShortcut(ctx, shortcut(ctx), null)
    }

    /** Mostra/esconde a entrada "Atalho SafeCircle" usada pelo botão lateral. */
    Function("setSideKeyEntryEnabled") { enabled: Boolean ->
      val ctx = context
      setLauncherEntry(ctx, enabled && SosShortcutStore.isEnabled(ctx))
      isLauncherEntryEnabled(ctx)
    }
  }

  private fun shortcut(ctx: Context): ShortcutInfoCompat =
    ShortcutInfoCompat.Builder(ctx, SHORTCUT_ID)
      .setShortLabel(ctx.getString(R.string.sc_shortcut_short_label))
      .setLongLabel(ctx.getString(R.string.sc_shortcut_long_label))
      .setIcon(IconCompat.createWithResource(ctx, R.drawable.sc_launcher_icon))
      .setIntent(DiscreetSosLink.intent(ctx, DiscreetSosLink.ORIGIN_SHORTCUT))
      .build()

  private fun setLauncherEntry(ctx: Context, enabled: Boolean) {
    ctx.packageManager.setComponentEnabledSetting(
      launcherComponent,
      if (enabled) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
      PackageManager.DONT_KILL_APP,
    )
  }

  private fun isLauncherEntryEnabled(ctx: Context): Boolean =
    ctx.packageManager.getComponentEnabledSetting(launcherComponent) ==
      PackageManager.COMPONENT_ENABLED_STATE_ENABLED

  companion object {
    private const val SHORTCUT_ID = "sos-discreto"
  }
}
