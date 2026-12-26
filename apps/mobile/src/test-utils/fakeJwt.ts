const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Base64url de um JSON ASCII (sem `Buffer`, que não existe nos tipos do app). */
function base64UrlJson(value: object): string {
  const text = JSON.stringify(value);
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < text.length; i += 1) {
    buffer = (buffer << 8) | (text.charCodeAt(i) & 0xff);
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += ALPHABET[(buffer >> bits) & 0x3f];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (6 - bits)) & 0x3f];
  return out;
}

/** JWT SINTÉTICO para testes: só o payload importa ao app (assinatura falsa). */
export function fakeJwt(sub: string): string {
  return `${base64UrlJson({ alg: "HS256" })}.${base64UrlJson({ sub, exp: 9_999_999_999 })}.sig`;
}
