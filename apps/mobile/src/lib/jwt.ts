/**
 * Identidade de um access token: só `sub` (conta) e `sid` (sessão), lidos do
 * payload SEM verificar a assinatura — servem apenas para o app comparar
 * identidades (a autorização é sempre do servidor). O token nunca é guardado.
 */
export interface AccessTokenIdentity {
  sub: string | null;
  sid: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function accessTokenIdentity(token: string | null | undefined): AccessTokenIdentity | null {
  if (!token) return null;
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(decodeBase64Url(payload)) as { sub?: unknown; sid?: unknown };
    const uuid = (value: unknown) => (typeof value === "string" && UUID.test(value) ? value : null);
    return { sub: uuid(claims.sub), sid: uuid(claims.sid) };
  } catch {
    return null;
  }
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64Url(input: string): string {
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  let bits = 0;
  let value = 0;
  let output = "";
  for (const char of base64) {
    if (char === "=") break;
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error("base64 inválido");
    value = (value << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output += String.fromCharCode((value >> bits) & 0xff);
    }
  }
  // O payload do JWT é ASCII (ids e números); não precisa de UTF-8 completo.
  return output;
}
