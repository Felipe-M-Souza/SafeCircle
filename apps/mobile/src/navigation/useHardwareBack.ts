import { useEffect, useRef } from "react";
import { BackHandler } from "react-native";

/**
 * Botão/gesto Voltar do Android (RC bugfix).
 *
 * O app usa uma pilha de telas própria (sem biblioteca de navegação). Sem um
 * listener de `hardwareBackPress`, o Android trata o Voltar como "sair da
 * Activity" e o app fechava mesmo com uma tela anterior na pilha.
 *
 * `handler` devolve `true` quando consumiu o Voltar (voltou uma tela) e
 * `false` quando não há nada para voltar — aí o sistema segue o comportamento
 * padrão (sair do app na tela raiz). Nunca bloqueia o Voltar globalmente.
 * No iOS e na web o `BackHandler` não emite eventos: não há efeito.
 */
export function useHardwareBack(handler: () => boolean): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () =>
      handlerRef.current(),
    );
    return () => subscription.remove();
  }, []);
}
