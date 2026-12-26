/**
 * Transporte binário das fotos de perfil (ADR 0022).
 *
 * O cliente JSON (`lib/api.ts`) usa `fetch` e texto; a foto precisa de bytes e
 * de progresso de envio, então usa `XMLHttpRequest`:
 *
 * - **download**: `responseType = "blob"` e `FileReader.readAsDataURL` — a
 *   imagem vira um `data:` URI que existe SÓ na memória do app. Nada vai para
 *   disco nem para o cache HTTP do sistema (o servidor ainda manda `no-store`).
 * - **upload**: corpo binário (`ArrayBuffer`) com `upload.onprogress`.
 *
 * Bytes, Base64 e URIs nunca são logados. Cancelamento por `AbortSignal`
 * (logout/troca de conta abortam tudo que está em andamento).
 */

export type DownloadResult =
  | { status: 200; dataUri: string; version: string | null }
  | { status: 304 }
  | { status: number; code?: string };

export type UploadResult = { status: number; body: unknown };

export interface PhotoTransport {
  download(input: {
    url: string;
    headers: Record<string, string>;
    signal?: AbortSignal;
  }): Promise<DownloadResult>;
  upload(input: {
    url: string;
    headers: Record<string, string>;
    body: Uint8Array;
    onProgress?: (fraction: number) => void;
    signal?: AbortSignal;
  }): Promise<UploadResult>;
}

/** Falha de rede/cancelamento (sem resposta HTTP). */
export class PhotoTransportError extends Error {
  constructor(readonly reason: "network" | "aborted" | "timeout") {
    super(reason);
    this.name = "PhotoTransportError";
  }
}

const DOWNLOAD_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 60_000;

/** `"abc"` → `abc` (só ETag forte, como o servidor emite). */
export function parseEtag(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^\s*"([A-Za-z0-9_-]{16,64})"\s*$/.exec(value);
  return match?.[1] ?? null;
}

function wireAbort(
  xhr: XMLHttpRequest,
  signal: AbortSignal | undefined,
  reject: (e: Error) => void,
) {
  if (!signal) return () => undefined;
  if (signal.aborted) {
    reject(new PhotoTransportError("aborted"));
    return () => undefined;
  }
  const onAbort = () => {
    xhr.abort();
    reject(new PhotoTransportError("aborted"));
  };
  signal.addEventListener("abort", onAbort);
  return () => signal.removeEventListener("abort", onAbort);
}

function readBlobAsDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === "string" && result.startsWith("data:image/jpeg;base64,")) {
        resolve(result);
      } else if (typeof result === "string" && result.startsWith("data:")) {
        // Alguns Android informam o tipo do blob como octet-stream: o servidor
        // só grava JPEG, então o conteúdo é sempre JPEG.
        resolve(`data:image/jpeg;base64,${result.slice(result.indexOf(",") + 1)}`);
      } else {
        reject(new PhotoTransportError("network"));
      }
    };
    reader.onerror = () => reject(new PhotoTransportError("network"));
    reader.readAsDataURL(blob);
  });
}

function errorCodeOf(text: unknown): string | undefined {
  if (typeof text !== "string" || text.length === 0 || text.length > 4096) return undefined;
  try {
    const code = (JSON.parse(text) as { code?: unknown }).code;
    return typeof code === "string" && code.length <= 64 ? code : undefined;
  } catch {
    return undefined;
  }
}

export const xhrPhotoTransport: PhotoTransport = {
  download({ url, headers, signal }) {
    return new Promise<DownloadResult>((resolve, reject) => {
      // Já cancelado (ex.: durante a renovação do token): nada é enviado.
      if (signal?.aborted) {
        reject(new PhotoTransportError("aborted"));
        return;
      }
      const xhr = new XMLHttpRequest();
      const unwire = wireAbort(xhr, signal, reject);
      xhr.open("GET", url);
      xhr.responseType = "blob";
      xhr.timeout = DOWNLOAD_TIMEOUT_MS;
      for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
      xhr.onload = () => {
        unwire();
        if (xhr.status === 200) {
          const version = parseEtag(xhr.getResponseHeader("etag"));
          readBlobAsDataUri(xhr.response as Blob).then(
            (dataUri) => resolve({ status: 200, dataUri, version }),
            reject,
          );
          return;
        }
        if (xhr.status === 304) {
          resolve({ status: 304 });
          return;
        }
        // Corpo de erro chega como blob; o código não é necessário (404 = iniciais).
        resolve({ status: xhr.status });
      };
      xhr.onerror = () => {
        unwire();
        reject(new PhotoTransportError("network"));
      };
      xhr.ontimeout = () => {
        unwire();
        reject(new PhotoTransportError("timeout"));
      };
      xhr.send();
    });
  },

  upload({ url, headers, body, onProgress, signal }) {
    return new Promise<UploadResult>((resolve, reject) => {
      // Já cancelado (ex.: durante a renovação do token): o envio NÃO sai —
      // senão uma troca cancelada ainda alteraria a foto no servidor.
      if (signal?.aborted) {
        reject(new PhotoTransportError("aborted"));
        return;
      }
      const xhr = new XMLHttpRequest();
      const unwire = wireAbort(xhr, signal, reject);
      xhr.open("PUT", url);
      xhr.timeout = UPLOAD_TIMEOUT_MS;
      for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
        };
      }
      xhr.onload = () => {
        unwire();
        const text = typeof xhr.responseText === "string" ? xhr.responseText : "";
        let parsed: unknown = undefined;
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            parsed = text ? JSON.parse(text) : undefined;
          } catch {
            parsed = undefined;
          }
        } else {
          parsed = { code: errorCodeOf(text) };
        }
        resolve({ status: xhr.status, body: parsed });
      };
      xhr.onerror = () => {
        unwire();
        reject(new PhotoTransportError("network"));
      };
      xhr.ontimeout = () => {
        unwire();
        reject(new PhotoTransportError("timeout"));
      };
      // Cópia exata dos bytes (o ArrayBuffer de um view pode ser maior).
      xhr.send(
        body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer,
      );
    });
  },
};

let activeTransport: PhotoTransport = xhrPhotoTransport;

/** Transporte em uso (testes injetam um falso). */
export function photoTransport(): PhotoTransport {
  return activeTransport;
}

export function setPhotoTransportForTests(transport: PhotoTransport | null): void {
  activeTransport = transport ?? xhrPhotoTransport;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 → bytes, sem depender de `atob` (nem todo motor JS o oferece). */
export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of clean) {
    buffer = (buffer << 6) | BASE64_ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (buffer >> bits) & 0xff;
    }
  }
  return out.subarray(0, index);
}
