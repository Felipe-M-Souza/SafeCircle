/**
 * Instrumentação do ciclo de vida do mapa nativo (RC, 2026-12-16).
 *
 * Serve para diagnosticar no aparelho (`adb logcat | grep SafeCircle:map`) por
 * que o Google Map não aparece no 1º ponto: tamanho real do contêiner, quando o
 * mapa fica pronto (`onMapReady`) e quando os tiles terminam de desenhar
 * (`onMapLoaded`).
 *
 * PRIVACIDADE: o tipo só aceita números (tamanho, tempo, geração) e motivos
 * fixos. Não há campo para latitude, longitude, endereço, nome ou e-mail — não
 * é possível logar localização por aqui.
 */
export type MapDiagnosticEvent =
  | "map_layout"
  | "map_mounted"
  | "map_ready"
  | "map_loaded"
  | "map_remount"
  | "map_fallback"
  | "map_retry";

export interface MapDiagnosticData {
  generation?: number;
  width?: number;
  height?: number;
  elapsedMs?: number;
  reason?: "load_timeout" | "user_retry";
}

type Sink = (event: MapDiagnosticEvent, data: MapDiagnosticData) => void;

const defaultSink: Sink = (event, data) => {
  // console.info chega ao logcat (ReactNativeJS) também no APK de preview.
  console.info(`[SafeCircle:map] ${event} ${JSON.stringify(data)}`);
};

let sink: Sink = defaultSink;

export function logMapEvent(event: MapDiagnosticEvent, data: MapDiagnosticData = {}): void {
  try {
    sink(event, data);
  } catch {
    // Diagnóstico nunca pode quebrar a tela.
  }
}

/** Testes: captura ou silencia os eventos. `null` volta ao padrão. */
export function setMapDiagnosticsSink(next: Sink | null): void {
  sink = next ?? defaultSink;
}
