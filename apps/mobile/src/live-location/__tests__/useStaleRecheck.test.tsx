import { renderHook } from "@testing-library/react-native";
import { STALE_RECHECK_MS, useStaleRecheck } from "../useLiveLocation";

/**
 * Missão 05.03, Frente E: quem acompanha não depende só do realtime. Com a
 * posição desatualizada e a sessão ativa, a tela confere via REST.
 */
describe("useStaleRecheck", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("desatualizado e ativo: confere a cada 20 s", async () => {
    const reload = jest.fn(async () => undefined);
    await renderHook(() => useStaleRecheck(true, reload));
    jest.advanceTimersByTime(STALE_RECHECK_MS * 3 + 10);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it("posição recente ou sessão encerrada: não consulta nada", async () => {
    const reload = jest.fn(async () => undefined);
    await renderHook(() => useStaleRecheck(false, reload));
    jest.advanceTimersByTime(STALE_RECHECK_MS * 5);
    expect(reload).not.toHaveBeenCalled();
  });

  it("voltou a atualizar: para de consultar", async () => {
    const reload = jest.fn(async () => undefined);
    const view = await renderHook(
      ({ active }: { active: boolean }) => useStaleRecheck(active, reload),
      {
        initialProps: { active: true },
      },
    );
    jest.advanceTimersByTime(STALE_RECHECK_MS + 10);
    expect(reload).toHaveBeenCalledTimes(1);
    await view.rerender({ active: false });
    jest.advanceTimersByTime(STALE_RECHECK_MS * 3);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
