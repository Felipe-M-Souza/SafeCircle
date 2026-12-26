import sharp from "sharp";

/**
 * Imagens SINTÉTICAS para os testes de foto de perfil (ADR 0022). Nenhuma foto
 * real: cores sólidas geradas na hora. As coordenadas GPS do EXIF são
 * fictícias (meio do oceano) e existem só para provar que são removidas.
 */

export async function solidJpeg(width = 400, height = 300, color = "#3366cc"): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

export async function solidPng(width = 300, height = 300, alpha = false): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: alpha ? 4 : 3,
      background: alpha ? { r: 0, g: 0, b: 0, alpha: 0 } : "#22aa55",
    },
  })
    .png()
    .toBuffer();
}

export async function solidWebp(width = 300, height = 300): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: "#aa2255" } })
    .webp()
    .toBuffer();
}

/** JPEG com EXIF de localização GPS (fictícia), câmera e autor. */
export async function jpegWithGpsExif(): Promise<Buffer> {
  return sharp({ create: { width: 320, height: 240, channels: 3, background: "#888888" } })
    .withExif({
      IFD0: { Make: "SyntheticCam", Model: "TestModel", Artist: "Pessoa Sintetica" },
      IFD3: {
        GPSLatitudeRef: "S",
        GPSLatitude: "30/1 0/1 0/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "20/1 0/1 0/1",
      },
    })
    .jpeg()
    .toBuffer();
}

/**
 * Metade esquerda vermelha, direita azul, gravada "deitada" com orientação
 * EXIF 6 (girar 90° no sentido horário para exibir). Exibida corretamente, o
 * vermelho fica EM CIMA e o azul EMBAIXO.
 */
export async function jpegWithOrientation6(): Promise<Buffer> {
  const half = { width: 200, height: 200, channels: 3 as const };
  const red = await sharp({ create: { ...half, background: "#ff0000" } })
    .png()
    .toBuffer();
  const blue = await sharp({ create: { ...half, background: "#0000ff" } })
    .png()
    .toBuffer();
  return sharp({ create: { width: 400, height: 200, channels: 3, background: "#000000" } })
    .composite([
      { input: red, left: 0, top: 0 },
      { input: blue, left: 200, top: 0 },
    ])
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 95 })
    .toBuffer();
}

export async function animatedWebp(): Promise<Buffer> {
  const frame = (color: string) =>
    sharp({ create: { width: 64, height: 64, channels: 3, background: color } })
      .png()
      .toBuffer();
  return sharp([await frame("#ff0000"), await frame("#00ff00")], { join: { animated: true } })
    .webp()
    .toBuffer();
}

export async function gif(): Promise<Buffer> {
  return sharp({ create: { width: 64, height: 64, channels: 3, background: "#123456" } })
    .gif()
    .toBuffer();
}

/** PNG válido com um chunk `acTL` (marca de APNG) inserido antes do IDAT. */
export async function apngLike(): Promise<Buffer> {
  const png = await solidPng(64, 64);
  const ihdrEnd = 8 + 12 + 13; // assinatura + IHDR (len+type+data+crc)
  const data = Buffer.alloc(8); // num_frames=0, num_plays=0 (o conteúdo não importa aqui)
  const chunk = Buffer.concat([
    Buffer.from([0, 0, 0, 8]),
    Buffer.from("acTL", "latin1"),
    data,
    Buffer.from([0, 0, 0, 0]), // CRC fictício: a recusa vem antes de decodificar
  ]);
  return Buffer.concat([png.subarray(0, ihdrEnd), chunk, png.subarray(ihdrEnd)]);
}

export const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script><rect width="64" height="64"/></svg>',
);

/** Cabeçalho de executável Windows ("MZ") com cara de qualquer coisa. */
export const FAKE_EXE = Buffer.concat([Buffer.from("MZ\x90\x00", "latin1"), Buffer.alloc(512, 7)]);

/** JPEG com assinatura certa e conteúdo corrompido. */
export function corruptJpeg(): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2048, 0x41)]);
}

/** PNG de uma cor com lado maior que o teto (comprime para poucos KB). */
export async function oversizedSidePng(): Promise<Buffer> {
  return sharp({ create: { width: 9000, height: 40, channels: 3, background: "#000000" } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** "Decompression bomb": 6000×6000 (36 MP) que comprime para poucos KB. */
export async function pixelBombPng(): Promise<Buffer> {
  return sharp({ create: { width: 6000, height: 6000, channels: 3, background: "#000000" } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

export async function averageColor(
  image: Buffer,
  region: { left: number; top: number; width: number; height: number },
): Promise<{ r: number; g: number; b: number }> {
  const { data } = await sharp(image)
    .extract(region)
    .resize(1, 1, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { r: data[0]!, g: data[1]!, b: data[2]! };
}
