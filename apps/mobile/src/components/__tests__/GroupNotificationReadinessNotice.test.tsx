import { render, screen } from "@testing-library/react-native";
import { GroupNotificationReadinessNotice } from "../GroupNotificationReadinessNotice";

/** Issue #82: aviso preventivo só quando ninguém do grupo pode ser avisado. */
describe("GroupNotificationReadinessNotice", () => {
  it("NONE: avisa sem citar ninguém", async () => {
    await render(<GroupNotificationReadinessNotice readiness="NONE" />);
    expect(screen.getByTestId("group-readiness-none")).toHaveTextContent(
      "Ninguém deste grupo pode receber notificações agora. Peça para abrirem o app e ativarem as notificações.",
    );
  });

  it.each(["SOME", "ALL", undefined] as const)("%s: não mostra nada", async (readiness) => {
    await render(<GroupNotificationReadinessNotice readiness={readiness} />);
    expect(screen.queryByTestId("group-readiness-none")).not.toBeOnTheScreen();
  });
});
