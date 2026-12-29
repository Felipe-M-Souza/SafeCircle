package expo.modules.sosshortcuts

import android.app.Activity
import android.os.Bundle

/**
 * B. Entrada "Atalho SafeCircle" para o botão lateral (ou qualquer inicializador).
 * Tela transparente que só repassa para o app e fecha. Se os atalhos foram desativados
 * depois, abre o app normalmente (nunca o fluxo de SOS).
 */
class ShortcutLauncherActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val target = if (SosShortcutStore.isEnabled(this)) {
      DiscreetSosLink.intent(this, DiscreetSosLink.ORIGIN_SIDE_KEY)
    } else {
      packageManager.getLaunchIntentForPackage(packageName)
    }
    if (target != null) startActivity(target)
    finish()
  }
}
