import { fireEvent, screen, waitFor } from "@testing-library/react-native";

/**
 * No aparelho o contêiner do mapa recebe `onLayout` do sistema; no Jest isso
 * não acontece sozinho. O MapView só é montado depois de um layout válido
 * (largura e altura > 0), então os testes disparam o layout explicitamente.
 */
export async function layoutLiveLocationMap(
  size: { width: number; height: number } = { width: 320, height: 260 },
): Promise<void> {
  const container = await screen.findByTestId("live-location-map-container");
  await fireEvent(container, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: size.width, height: size.height } },
  });
}

/** Faz o layout do contêiner e espera o marcador desenhado no mapa pronto. */
export async function expectLiveLocationMarkerVisible(): Promise<void> {
  await layoutLiveLocationMap();
  await waitFor(() => expect(screen.getByTestId("live-location-marker")).toBeOnTheScreen());
}
