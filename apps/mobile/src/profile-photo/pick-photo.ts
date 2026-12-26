import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";

/**
 * Escolha e preparo da foto no aparelho (ADR 0022).
 *
 * - **Galeria**: seletor de fotos do sistema (Android Photo Picker), que não
 *   exige permissão de armazenamento — o app só recebe a foto escolhida.
 * - **Câmera**: a permissão é pedida SÓ quando a pessoa toca em "Tirar foto".
 *   Negada não bloqueia nada: a galeria continua disponível.
 * - **Recorte**: o editor do próprio seletor, travado em 1:1. Se o sistema
 *   devolver algo não quadrado, recortamos o centro aqui.
 * - **Redução**: 512×512 JPEG antes de enviar (o servidor reprocessa para
 *   256×256 de qualquer forma e remove metadados; aqui é só para gastar
 *   menos dados). `exif: false`: o app nem lê o EXIF da foto.
 *
 * Nada aqui faz reconhecimento facial ou análise do conteúdo.
 */

export const UPLOAD_SIDE = 512;
const UPLOAD_QUALITY = 0.85;

export type PickSource = "gallery" | "camera";

export type PickResult =
  | { kind: "picked"; dataUri: string; base64: string }
  | { kind: "cancelled" }
  | { kind: "denied"; blocked: boolean }
  | { kind: "error" };

export async function pickProfilePhoto(source: PickSource): Promise<PickResult> {
  try {
    if (source === "camera") {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        return { kind: "denied", blocked: permission.canAskAgain === false };
      }
    }
    const options: ImagePicker.ImagePickerOptions = {
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 1,
      exif: false,
      base64: false,
    };
    const result =
      source === "camera"
        ? await ImagePicker.launchCameraAsync(options)
        : await ImagePicker.launchImageLibraryAsync(options);
    if (result.canceled || !result.assets?.[0]) return { kind: "cancelled" };
    return await prepareForUpload(result.assets[0]);
  } catch {
    return { kind: "error" };
  }
}

/** Recorte central quadrado + 512×512 JPEG, em memória (Base64). */
export async function prepareForUpload(asset: {
  uri: string;
  width: number;
  height: number;
}): Promise<PickResult> {
  const actions: ImageManipulator.Action[] = [];
  if (asset.width > 0 && asset.height > 0 && asset.width !== asset.height) {
    const side = Math.min(asset.width, asset.height);
    actions.push({
      crop: {
        originX: Math.floor((asset.width - side) / 2),
        originY: Math.floor((asset.height - side) / 2),
        width: side,
        height: side,
      },
    });
  }
  actions.push({ resize: { width: UPLOAD_SIDE, height: UPLOAD_SIDE } });
  const output = await ImageManipulator.manipulateAsync(asset.uri, actions, {
    compress: UPLOAD_QUALITY,
    format: ImageManipulator.SaveFormat.JPEG,
    base64: true,
  });
  if (!output.base64) return { kind: "error" };
  return {
    kind: "picked",
    base64: output.base64,
    dataUri: `data:image/jpeg;base64,${output.base64}`,
  };
}
