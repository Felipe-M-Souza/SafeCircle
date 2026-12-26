import { Keyboard, Platform, ScrollView, type KeyboardEvent } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  KeyboardAwareScrollView,
  REVEAL_MARGIN,
  keyboardOverlap,
  scrollDeltaToReveal,
  setMeasureForTests,
  type WindowBox,
} from "../KeyboardAwareScrollView";
import { TextField } from "../TextField";

describe("cálculos (sem números fixos por aparelho)", () => {
  it("keyboardOverlap: só a parte da área que fica atrás do teclado", () => {
    expect(keyboardOverlap(800, 500)).toBe(300);
    // Sistema já encolheu a janela (sem edge-to-edge): nada a reservar.
    expect(keyboardOverlap(500, 500)).toBe(0);
    expect(keyboardOverlap(480, 500)).toBe(0);
  });

  it("scrollDeltaToReveal: rola o mínimo para o campo inteiro ficar visível", () => {
    const viewport = { top: 0, bottom: 500 };
    expect(scrollDeltaToReveal({ top: 100, bottom: 180 }, viewport)).toBe(0);
    expect(scrollDeltaToReveal({ top: 600, bottom: 680 }, viewport)).toBe(
      680 - (500 - REVEAL_MARGIN),
    );
    expect(scrollDeltaToReveal({ top: -50, bottom: 30 }, viewport)).toBe(-50 - REVEAL_MARGIN);
    // Campo maior que a área visível (tela pequena, fonte grande): prioriza o topo.
    expect(scrollDeltaToReveal({ top: 300, bottom: 900 }, viewport)).toBe(300 - REVEAL_MARGIN);
  });
});

describe.each(["android", "ios"] as const)("KeyboardAwareScrollView (%s)", (os) => {
  type Handler = (event: KeyboardEvent) => void;
  let handlers: Record<string, Handler>;
  let scrollTo: jest.Mock;
  let boxes: Record<string, WindowBox>;
  let boxesMeasure: Parameters<typeof setMeasureForTests>[0] & {};

  const originalOS = Platform.OS;
  beforeAll(() => {
    Object.defineProperty(Platform, "OS", { value: os, configurable: true });
  });
  afterAll(() => {
    Object.defineProperty(Platform, "OS", { value: originalOS, configurable: true });
  });
  // Android (alvo do bug): só "did"; iOS: "will".
  const showEvent = os === "android" ? "keyboardDidShow" : "keyboardWillShow";
  const hideEvent = os === "android" ? "keyboardDidHide" : "keyboardWillHide";

  beforeEach(() => {
    handlers = {};
    jest.spyOn(Keyboard, "addListener").mockImplementation(((event: string, handler: Handler) => {
      handlers[event] = handler;
      return { remove: jest.fn() };
    }) as never);
    scrollTo = (ScrollView.prototype as unknown as { scrollTo: jest.Mock }).scrollTo;
    scrollTo.mockReset();
    // A posição na janela acompanha a rolagem, como num aparelho.
    let scrollY = 0;
    scrollTo.mockImplementation(({ y }: { y: number }) => {
      scrollY = y;
    });
    // Tela de 800 de altura; a área ocupa tudo; o campo está perto do fim.
    boxes = { area: { top: 0, bottom: 800 }, "confirm-field": { top: 640, bottom: 720 } };
    boxesMeasure = async (target) => {
      const id = (target as { props?: { testID?: string } } | null)?.props?.testID;
      const box = id ? boxes[id] : undefined;
      if (!box) return null;
      if (id === "area") return box;
      return { top: box.top - scrollY, bottom: box.bottom - scrollY };
    };
    setMeasureForTests(boxesMeasure);
  });

  afterEach(() => {
    setMeasureForTests(null);
    jest.restoreAllMocks();
  });

  const keyboard = (screenY: number) =>
    ({
      endCoordinates: { screenY, height: 800 - screenY, screenX: 0, width: 400 },
    }) as KeyboardEvent;
  const show = (screenY: number) => act(async () => handlers[showEvent]!(keyboard(screenY)));
  const hide = () => act(async () => handlers[hideEvent]!(keyboard(800)));
  const frame = () =>
    act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));

  async function renderForm() {
    await render(
      <KeyboardAwareScrollView testID="area">
        <TextField label="Nome" value="" testID="name" />
        <TextField label="Confirmar senha" value="" testID="confirm" />
      </KeyboardAwareScrollView>,
    );
  }

  const paddingBottom = () => {
    const style = [screen.getByTestId("area").props.style].flat(Infinity) as Array<{
      paddingBottom?: number;
    } | null>;
    return style.reduce((acc, s) => (s?.paddingBottom !== undefined ? s.paddingBottom : acc), 0);
  };

  it("teclado aberto: reserva o espaço sobreposto e rola até o campo focado", async () => {
    await renderForm();
    await fireEvent(screen.getByTestId("confirm"), "focus");
    await show(450); // teclado cobre de 450 a 800
    expect(paddingBottom()).toBe(350);
    await frame();
    // Visível vai de 0 a 450 (menos a folga): sobe o campo até 450 - margem.
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 720 - (450 - REVEAL_MARGIN), animated: false });
    // Revelar de novo (novo layout, evento repetido) não rola a mais.
    const calls = scrollTo.mock.calls.length;
    await show(450);
    await frame();
    expect(scrollTo).toHaveBeenCalledTimes(calls);
  });

  it("campo focado que cresce (aviso novo abaixo dele) é revelado de novo (Codex P2)", async () => {
    await renderForm();
    await fireEvent(screen.getByTestId("confirm"), "focus");
    await show(450);
    await frame();
    const firstY = scrollTo.mock.calls.at(-1)![0].y as number;
    // Digitar faz aparecer "As senhas…": o campo ganha 40 de altura.
    boxes["confirm-field"] = { top: 640, bottom: 760 };
    await fireEvent(screen.getByTestId("area-scroll"), "contentSizeChange", 400, 1200);
    await act(async () => undefined);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: firstY + 40, animated: false });
  });

  it("pedidos simultâneos de revelar não aplicam a mesma correção duas vezes (Codex P2)", async () => {
    await renderForm();
    await show(450);
    await frame();
    scrollTo.mockClear();
    // Medidas lentas: os dois pedidos chegam antes de qualquer resposta.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = boxesMeasure;
    setMeasureForTests(async (target) => {
      await gate;
      return slow(target);
    });
    await fireEvent(screen.getByTestId("confirm"), "focus");
    await fireEvent(screen.getByTestId("area-scroll"), "contentSizeChange", 400, 1200);
    await act(async () => release());
    await act(async () => undefined);
    // Uma correção só (720 - (450 - margem)); a segunda rodada mede de novo e
    // vê o campo já visível.
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 720 - (450 - REVEAL_MARGIN), animated: false });
  });

  it("conteúdo que muda com o teclado fechado não rola", async () => {
    await renderForm();
    await fireEvent(screen.getByTestId("confirm"), "focus");
    await fireEvent(screen.getByTestId("area-scroll"), "contentSizeChange", 400, 1200);
    await act(async () => undefined);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("teclado fechado: nenhum espaço vazio sobra", async () => {
    await renderForm();
    await show(450);
    expect(paddingBottom()).toBe(350);
    await hide();
    expect(paddingBottom()).toBe(0);
  });

  it("'Próximo' com o teclado já aberto revela o novo campo na hora", async () => {
    await renderForm();
    await show(450);
    scrollTo.mockClear();
    await fireEvent(screen.getByTestId("confirm"), "focus");
    await act(async () => undefined);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("campo já visível não rola", async () => {
    boxes["name-field"] = { top: 100, bottom: 180 };
    await renderForm();
    await fireEvent(screen.getByTestId("name"), "focus");
    await show(450);
    await frame();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("janela já encolhida pelo sistema: não reserva espaço em dobro", async () => {
    boxes.area = { top: 0, bottom: 450 };
    await renderForm();
    await show(450);
    expect(paddingBottom()).toBe(0);
  });
});
