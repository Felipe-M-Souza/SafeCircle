import sharp, { type Metadata, type SharpOptions } from "sharp";
import { errors } from "../../shared/errors.js";

/**
 * Normalização das fotos de perfil (ADR 0022).
 *
 * O servidor NUNCA confia no que o app diz: extensão, `Content-Type` e
 * compressão feita no aparelho são ignorados. A decisão vem dos bytes:
 *
 * 1. **Assinatura** — só JPEG, PNG e WebP estáticos passam. SVG, GIF, HEIC,
 *    executáveis, ZIP e qualquer outra coisa param aqui, antes de decodificar.
 * 2. **Cabeçalho** — o formato detectado pelo decodificador precisa bater com a
 *    assinatura; imagens animadas (WebP com várias páginas, APNG) são
 *    recusadas; largura, altura e total de pixels têm teto ANTES de alocar o
 *    bitmap (proteção contra "decompression bombs").
 * 3. **Reencodificação** — orientação EXIF aplicada, recorte central quadrado
 *    (sem detecção de rosto ou "atenção": nenhuma análise biométrica),
 *    256×256, fundo branco para transparência, sRGB, JPEG. Nada de metadados
 *    sai (EXIF, GPS, XMP, ICC, miniatura): o arquivo gravado é outro arquivo.
 * 4. **Verificação** — o resultado é relido e conferido (formato, tamanho,
 *    ausência de EXIF) antes de ir para o banco.
 *
 * Bytes, Base64 e metadados nunca são logados nem entram em mensagens de erro.
 */

export const PROFILE_PHOTO_OUTPUT_SIZE = 256;
/** Teto do arquivo FINAL gravado (o CHECK do banco repete este valor). */
export const PROFILE_PHOTO_MAX_STORED_BYTES = 128 * 1024;
/** Teto do corpo aceito no upload (o app já envia bem menos que isto). */
export const PROFILE_PHOTO_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Maior lado aceito na imagem recebida. */
export const PROFILE_PHOTO_MAX_INPUT_SIDE = 8192;
/** Menor lado aceito (abaixo disso não há rosto reconhecível a olho nu). */
export const PROFILE_PHOTO_MIN_INPUT_SIDE = 32;
/**
 * Teto de pixels decodificados: 24 MP ≈ 96 MB em RGBA no pior caso (PNG, que
 * não tem redução na decodificação). Com no máximo 2 processamentos
 * simultâneos, o pico fica abaixo de ~200 MB.
 */
export const PROFILE_PHOTO_MAX_INPUT_PIXELS = 24_000_000;
/** Tempo máximo de CPU por imagem no libvips. */
const PROCESSING_TIMEOUT_SECONDS = 5;
/** Qualidades tentadas em ordem até caber no teto (256×256 quase sempre cabe na 1ª). */
const JPEG_QUALITIES = [82, 72, 60, 45, 30] as const;

export type DetectedFormat = "jpeg" | "png" | "webp";

export interface NormalizedPhoto {
  content: Buffer;
  mediaType: "image/jpeg";
  width: number;
  height: number;
  byteSize: number;
}

// Sem cache de operações (cada foto é processada uma vez) e uma thread por
// imagem: o limite de concorrência fica explícito no `ProcessingGate`.
sharp.cache(false);
sharp.concurrency(1);

/** Formato pelos primeiros bytes. `null` = não é imagem aceita. */
export function sniffImageFormat(bytes: Buffer): DetectedFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "png";
  }
  if (
    bytes.length >= 12 &&
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

/**
 * PNG animado (APNG) tem um chunk `acTL` antes do primeiro `IDAT`. O libvips
 * decodificaria só o 1º quadro, mas a regra é recusar imagem animada.
 * Percorre só os cabeçalhos dos chunks (sem ler os dados).
 */
export function isAnimatedPng(bytes: Buffer): boolean {
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (type === "acTL") return true;
    if (type === "IDAT" || type === "IEND") return false;
    offset += 12 + length;
  }
  return false;
}

/**
 * Valida e normaliza. Lança `PROFILE_PHOTO_UNSUPPORTED` (formato) ou
 * `PROFILE_PHOTO_INVALID` (malformada, dimensões, falha de decodificação).
 */
export async function normalizeProfilePhoto(input: Buffer): Promise<NormalizedPhoto> {
  if (input.length === 0) throw errors.profilePhotoInvalid();
  if (input.length > PROFILE_PHOTO_MAX_UPLOAD_BYTES) throw errors.payloadTooLarge();

  const sniffed = sniffImageFormat(input);
  if (!sniffed) throw errors.profilePhotoUnsupported();
  if (sniffed === "png" && isAnimatedPng(input)) throw errors.profilePhotoUnsupported();

  const decoderOptions: SharpOptions = {
    limitInputPixels: PROFILE_PHOTO_MAX_INPUT_PIXELS,
    failOn: "error",
    sequentialRead: true,
    // Só o 1º quadro é decodificado; a recusa de animação vem do `pages`.
    animated: false,
  };

  let metadata: Metadata;
  try {
    metadata = await sharp(input, decoderOptions).metadata();
  } catch {
    throw errors.profilePhotoInvalid();
  }

  if (metadata.format !== sniffed) throw errors.profilePhotoUnsupported();
  if ((metadata.pages ?? 1) > 1) throw errors.profilePhotoUnsupported();
  const { width, height } = metadata;
  if (
    !width ||
    !height ||
    width < PROFILE_PHOTO_MIN_INPUT_SIDE ||
    height < PROFILE_PHOTO_MIN_INPUT_SIDE ||
    width > PROFILE_PHOTO_MAX_INPUT_SIDE ||
    height > PROFILE_PHOTO_MAX_INPUT_SIDE ||
    width * height > PROFILE_PHOTO_MAX_INPUT_PIXELS
  ) {
    throw errors.profilePhotoInvalid();
  }

  for (const quality of JPEG_QUALITIES) {
    let content: Buffer;
    try {
      content = await sharp(input, decoderOptions)
        .timeout({ seconds: PROCESSING_TIMEOUT_SECONDS })
        // Sem argumentos: aplica a orientação EXIF e descarta a tag.
        .rotate()
        .resize(PROFILE_PHOTO_OUTPUT_SIZE, PROFILE_PHOTO_OUTPUT_SIZE, {
          fit: "cover",
          position: "centre",
        })
        .flatten({ background: "#ffffff" })
        .toColourspace("srgb")
        // Sem `withMetadata`/`keepMetadata`: EXIF, GPS, XMP e ICC são descartados.
        .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:2:0" })
        .toBuffer();
    } catch {
      throw errors.profilePhotoInvalid();
    }

    if (content.length > PROFILE_PHOTO_MAX_STORED_BYTES) continue;

    // Confere o que vai ser gravado, não o que se esperava gravar.
    const out = await sharp(content).metadata();
    if (
      out.format !== "jpeg" ||
      out.width !== PROFILE_PHOTO_OUTPUT_SIZE ||
      out.height !== PROFILE_PHOTO_OUTPUT_SIZE ||
      out.exif !== undefined ||
      out.xmp !== undefined ||
      out.icc !== undefined
    ) {
      throw errors.profilePhotoInvalid();
    }
    return {
      content,
      mediaType: "image/jpeg",
      width: out.width,
      height: out.height,
      byteSize: content.length,
    };
  }
  throw errors.profilePhotoInvalid();
}

/**
 * Limite de processamentos simultâneos (CPU e memória do libvips). Quem passa
 * do teto da fila recebe `PROFILE_PHOTO_BUSY` na hora — melhor que empilhar
 * decodificações e derrubar a instância que também atende o SOS.
 */
export class ProcessingGate {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly maxConcurrent = 2,
    private readonly maxQueued = 4,
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      if (this.waiting.length >= this.maxQueued) throw errors.profilePhotoBusy();
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active += 1;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }

  get stats(): { active: number; queued: number } {
    return { active: this.active, queued: this.waiting.length };
  }
}
