import { act, render } from "@testing-library/react-native";
import { DEADLINE_RESYNC_DELAYS_MS, useDeadlineResync } from "../deadline-resync";

/**
 * Resync no vencimento (RC bugfix JOURNEY-OVERDUE): ao zerar, consulta já;
 * se o servidor ainda disser ACTIVE (scheduler ainda não rodou), repete com
 * backoff curto e limitado; para assim que o chamador deixar de pedir.
 */
function Harness({
  resyncKey,
  reload,
}: {
  resyncKey: string | null;
  reload: () => Promise<unknown>;
}): null {
  useDeadlineResync(resyncKey, reload);
  return null;
}

async function advance(ms: number): Promise<void> {
  // Versão assíncrona: as promessas do reload resolvem entre os timers.
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

describe("useDeadlineResync", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("sem chave não consulta", async () => {
    const reload = jest.fn(async () => undefined);
    await render(<Harness resyncKey={null} reload={reload} />);
    await advance(10 * 60_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it("consulta imediatamente e segue o backoff até esgotar; depois não faz polling", async () => {
    const reload = jest.fn(async () => undefined);
    await render(<Harness resyncKey="j1" reload={reload} />);

    await advance(0);
    expect(reload).toHaveBeenCalledTimes(1);
    for (let i = 1; i < DEADLINE_RESYNC_DELAYS_MS.length; i += 1) {
      await advance(DEADLINE_RESYNC_DELAYS_MS[i]! - 1);
      expect(reload).toHaveBeenCalledTimes(i);
      await advance(1);
      expect(reload).toHaveBeenCalledTimes(i + 1);
    }

    await advance(60 * 60_000);
    expect(reload).toHaveBeenCalledTimes(DEADLINE_RESYNC_DELAYS_MS.length);
  });

  it("para assim que o servidor confirma (chave vira null)", async () => {
    const reload = jest.fn(async () => undefined);
    const view = await render(<Harness resyncKey="j1" reload={reload} />);
    await advance(0);
    await advance(DEADLINE_RESYNC_DELAYS_MS[1]!);
    expect(reload).toHaveBeenCalledTimes(2);

    await view.rerender(<Harness resyncKey={null} reload={reload} />);
    await advance(10 * 60_000);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("falha de rede não interrompe as tentativas", async () => {
    const reload = jest.fn(async () => {
      throw new Error("offline");
    });
    await render(<Harness resyncKey="j1" reload={reload} />);
    await advance(0);
    await advance(DEADLINE_RESYNC_DELAYS_MS[1]!);
    await advance(DEADLINE_RESYNC_DELAYS_MS[2]!);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it("um novo prazo (outra chave) ganha sua própria sequência", async () => {
    const reload = jest.fn(async () => undefined);
    const view = await render(<Harness resyncKey="j1" reload={reload} />);
    await advance(10 * 60_000);
    const afterFirst = reload.mock.calls.length;
    expect(afterFirst).toBe(DEADLINE_RESYNC_DELAYS_MS.length);

    await view.rerender(<Harness resyncKey="j2" reload={reload} />);
    await advance(0);
    expect(reload).toHaveBeenCalledTimes(afterFirst + 1);
  });
});
