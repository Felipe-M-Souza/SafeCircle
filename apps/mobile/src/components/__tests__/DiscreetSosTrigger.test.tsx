import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  DISCREET_COUNTDOWN_MS,
  DiscreetSosTrigger,
  type DiscreetSendResult,
} from "../DiscreetSosTrigger";
import { DEFAULT_HOLD_DURATION_MS } from "../useHoldGesture";

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

async function hold(testID = "discreet-sos", ms = DEFAULT_HOLD_DURATION_MS) {
  await fireEvent(screen.getByTestId(testID), "pressIn");
  await advance(ms);
}

function deferred() {
  let resolve!: (value: DiscreetSendResult) => void;
  const promise = new Promise<DiscreetSendResult>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("DiscreetSosTrigger (SOS discreto v1)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("soltar antes de 2 s não inicia a contagem nem envia", async () => {
    const onSend = jest.fn(async () => ({ ok: true }) as const);
    await render(<DiscreetSosTrigger mode="live" onSend={onSend} />);

    await hold("discreet-sos", DEFAULT_HOLD_DURATION_MS - 100);
    await fireEvent(screen.getByTestId("discreet-sos"), "pressOut");
    await advance(DISCREET_COUNTDOWN_MS + 1000);

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByText("Enviando...")).not.toBeOnTheScreen();
  });

  it("depois do gesto mostra 'Enviando...' e Cancelar; só envia ao fim da contagem", async () => {
    const onSend = jest.fn(async () => ({ ok: true }) as const);
    await render(<DiscreetSosTrigger mode="live" onSend={onSend} />);

    await hold();
    expect(screen.getByText("Enviando...")).toBeOnTheScreen();
    expect(screen.getByTestId("discreet-sos-cancel")).toBeOnTheScreen();

    await advance(DISCREET_COUNTDOWN_MS - 1);
    expect(onSend).not.toHaveBeenCalled();
    await advance(1);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("cancelar durante a contagem não envia nada", async () => {
    const onSend = jest.fn(async () => ({ ok: true }) as const);
    await render(<DiscreetSosTrigger mode="live" onSend={onSend} />);

    await hold();
    await fireEvent.press(screen.getByTestId("discreet-sos-cancel"));
    await advance(DISCREET_COUNTDOWN_MS * 2);

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText("Envio cancelado.")).toBeOnTheScreen();
  });

  it("'Solicitação enviada.' só aparece depois da confirmação do servidor", async () => {
    const pending = deferred();
    const onSend = jest.fn(() => pending.promise);
    await render(<DiscreetSosTrigger mode="live" onSend={onSend} />);

    await hold();
    await advance(DISCREET_COUNTDOWN_MS);
    expect(screen.getByText("Enviando...")).toBeOnTheScreen();
    expect(screen.queryByText("Solicitação enviada.")).not.toBeOnTheScreen();
    expect(screen.queryByTestId("discreet-sos-cancel")).not.toBeOnTheScreen();

    await act(async () => pending.resolve({ ok: true }));
    expect(screen.getByText("Solicitação enviada.")).toBeOnTheScreen();
    // Visual neutro: nenhuma palavra de emergência na confirmação.
    expect(screen.queryByText(/alerta|SOS|emergência/i)).not.toBeOnTheScreen();
  });

  it("falha é dita com clareza e 'Tentar novamente' reenvia uma única vez por toque", async () => {
    const first = deferred();
    const second = deferred();
    const onSend = jest
      .fn<Promise<DiscreetSendResult>, []>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render(<DiscreetSosTrigger mode="live" onSend={onSend} />);

    await hold();
    await advance(DISCREET_COUNTDOWN_MS);
    await act(async () =>
      first.resolve({ ok: false, message: "Não foi possível enviar. Tente novamente." }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Não foi possível enviar. Tente novamente.",
    );
    expect(screen.queryByText("Solicitação enviada.")).not.toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("discreet-sos-retry"));
    expect(onSend).toHaveBeenCalledTimes(2);
    await act(async () => second.resolve({ ok: true }));
    expect(screen.getByText("Solicitação enviada.")).toBeOnTheScreen();
  });

  it("regressão (Codex P2): 'Tentar novamente' não envia enquanto o gatilho está desabilitado", async () => {
    const onSend = jest
      .fn<Promise<DiscreetSendResult>, []>()
      .mockResolvedValueOnce({ ok: false, message: "Não foi possível enviar. Tente novamente." });
    const view = await render(<DiscreetSosTrigger mode="live" onSend={onSend} />);
    await hold();
    await advance(DISCREET_COUNTDOWN_MS);
    expect(await screen.findByTestId("discreet-sos-retry")).toBeOnTheScreen();

    await view.rerender(<DiscreetSosTrigger mode="live" onSend={onSend} disabled />);
    await fireEvent.press(screen.getByTestId("discreet-sos-retry"));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("toques repetidos não disparam envios concorrentes", async () => {
    const pending = deferred();
    const onSend = jest.fn(() => pending.promise);
    await render(<DiscreetSosTrigger mode="live" onSend={onSend} />);

    await hold();
    await advance(DISCREET_COUNTDOWN_MS);
    // Enquanto envia, a área fica desabilitada: novo gesto não começa outra contagem.
    await hold();
    await advance(DISCREET_COUNTDOWN_MS);
    expect(onSend).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ ok: true }));
  });

  it("modo de teste: mesmo gesto e contagem, nunca envia", async () => {
    const onSend = jest.fn(async () => ({ ok: true }) as const);
    await render(<DiscreetSosTrigger mode="practice" onSend={onSend} />);

    await hold("discreet-sos-practice");
    expect(screen.getByText("Enviando...")).toBeOnTheScreen();
    await advance(DISCREET_COUNTDOWN_MS);

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText("Teste concluído. Nada foi enviado.")).toBeOnTheScreen();

    // Pode treinar de novo.
    await hold("discreet-sos-practice");
    await advance(DISCREET_COUNTDOWN_MS);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("acessível: rótulo, dica e estado ocupado para leitores de tela", async () => {
    await render(
      <DiscreetSosTrigger mode="live" onSend={jest.fn(async () => ({ ok: true }) as const)} />,
    );
    const area = screen.getByRole("button", { name: "SOS discreto" });
    expect(area.props.accessibilityHint).toContain("dois segundos");

    await hold();
    expect(screen.getByTestId("discreet-sos")).toBeDisabled();
    expect(screen.getByTestId("discreet-sos-status").props.accessibilityLiveRegion).toBe("polite");
  });

  it("desabilitado não inicia o gesto", async () => {
    const onSend = jest.fn(async () => ({ ok: true }) as const);
    await render(<DiscreetSosTrigger mode="live" onSend={onSend} disabled />);
    await hold();
    await advance(DISCREET_COUNTDOWN_MS);
    expect(onSend).not.toHaveBeenCalled();
  });
});
