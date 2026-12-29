/**
 * Câmera opcional no Android.
 *
 * A permissão CAMERA (foto de perfil) faz a Play Store presumir que o app
 * EXIGE câmera com foco automático e esconde o SafeCircle de aparelhos sem
 * câmera traseira. A câmera é só uma das formas de escolher a foto (a galeria
 * também serve), então os recursos ficam declarados como não obrigatórios.
 */
const { withAndroidManifest } = require("expo/config-plugins");

const OPTIONAL_FEATURES = ["android.hardware.camera", "android.hardware.camera.autofocus"];

function withOptionalCamera(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const features = (manifest["uses-feature"] ??= []);
    for (const name of OPTIONAL_FEATURES) {
      const existing = features.find((feature) => feature.$?.["android:name"] === name);
      if (existing) {
        existing.$["android:required"] = "false";
      } else {
        features.push({ $: { "android:name": name, "android:required": "false" } });
      }
    }
    return mod;
  });
}

module.exports = withOptionalCamera;
module.exports.OPTIONAL_FEATURES = OPTIONAL_FEATURES;
