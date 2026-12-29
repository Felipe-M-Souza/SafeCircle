import { fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { MapStatusStrip } from "../MapStatusStrip";
import { Collapsible } from "../ui/primitives";

describe("MapStatusStrip (indicadores compactos do mapa)", () => {
  it("mostra estado, última atualização e precisão como pílulas", async () => {
    await render(
      <MapStatusStrip
        status={{ label: "Localização ao vivo", tone: "success" }}
        lastUpdate="Última atualização há 5 s"
        accuracy="Precisão aproximada: 15 m"
      />,
    );
    expect(screen.getByTestId("map-status")).toHaveTextContent("Localização ao vivo");
    expect(screen.getByTestId("map-last-update")).toHaveTextContent("Última atualização há 5 s");
    expect(screen.getByTestId("map-accuracy")).toHaveTextContent("Precisão aproximada: 15 m");
  });

  it("sem nenhum dado não renderiza nada", async () => {
    await render(<MapStatusStrip />);
    expect(screen.queryByTestId("map-status-strip")).not.toBeOnTheScreen();
  });
});

describe("Collapsible", () => {
  it("fechado por padrão; abre ao tocar e anuncia o estado", async () => {
    await render(
      <Collapsible title="Mais detalhes" testID="more">
        <Text>Conteúdo</Text>
      </Collapsible>,
    );
    const header = screen.getByTestId("more");
    expect(header.props.accessibilityState).toMatchObject({ expanded: false });
    expect(screen.queryByText("Conteúdo")).not.toBeOnTheScreen();
    await fireEvent.press(header);
    expect(screen.getByText("Conteúdo")).toBeOnTheScreen();
    expect(screen.getByTestId("more").props.accessibilityState).toMatchObject({ expanded: true });
  });
});
