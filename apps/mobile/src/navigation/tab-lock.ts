import { createContext, useContext } from "react";

/**
 * Trava da barra inferior enquanto um pedido de ajuda está sendo enviado ou
 * o SOS discreto está em contagem: trocar de aba no meio do envio desmontaria
 * a tela que acompanha a resposta do servidor. Fora da área autenticada (e nos
 * testes de componente isolado) é um no-op.
 */
export const TabLockContext = createContext<(locked: boolean) => void>(() => undefined);

export function useTabLock(): (locked: boolean) => void {
  return useContext(TabLockContext);
}

/**
 * Estado da trava, para telas-raiz que também navegam (ex.: avatar e atalhos
 * da Início): enquanto o SOS está em andamento elas ficam desabilitadas, como
 * a barra inferior.
 */
export const TabLockStateContext = createContext(false);

export function useTabsLocked(): boolean {
  return useContext(TabLockStateContext);
}
