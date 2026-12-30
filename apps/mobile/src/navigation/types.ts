export type Screen =
  | { name: "home" }
  // Navegação inferior (design system v2): raízes das abas SOS e Atividades.
  // `shortcutAt`: aberta por um atalho do SOS discreto (missão 05.02) — o
  // valor (instante) distingue aberturas seguidas; nunca dispara envio.
  | { name: "sos"; shortcutAt?: number }
  | { name: "activities" }
  | { name: "groups" }
  | { name: "createGroup" }
  | { name: "groupDetails"; groupId: string }
  | { name: "invite"; groupId: string; groupName: string }
  // Missão 05.03 — exclusão do grupo (só OWNER)
  | { name: "deleteGroup"; groupId: string; groupName: string }
  | { name: "invitations" }
  // Phase 3 — Alerta de Emergência
  | { name: "activeAlerts" }
  | { name: "alertDetails"; alertId: string; justActivated?: boolean }
  // Phase 7 — Check-in de Segurança
  | { name: "newCheckin" }
  | { name: "checkinDetails"; checkinId: string }
  | { name: "groupCheckins"; groupId: string; groupName: string }
  // Phase 8 — Trajeto Seguro
  | { name: "newJourney" }
  | { name: "journeyDetails"; journeyId: string }
  | { name: "groupJourneys"; groupId: string; groupName: string }
  // Locais Seguros v1
  | { name: "safePlaces" }
  | { name: "safePlaceForm"; safePlaceId?: string }
  // Phase 12 — Exclusão de conta
  | { name: "deleteAccount" }
  // SOS discreto v1 (ADR 0018)
  | { name: "discreetSosSettings" }
  | { name: "deviceStatusSettings" }
  // Foto de perfil v1 (ADR 0022)
  | { name: "profile" }
  | { name: "profilePhotoOnboarding" };

export interface Nav {
  navigate: (screen: Screen) => void;
  replace: (screen: Screen) => void;
  goBack: () => void;
  reset: (screen: Screen) => void;
}

/** Destinos da barra de navegação inferior, na ordem exibida. */
export const TAB_ROOTS = ["home", "groups", "sos", "activities", "profile"] as const;
export type TabRoot = (typeof TAB_ROOTS)[number];

export function isTabRoot(name: Screen["name"]): name is TabRoot {
  return (TAB_ROOTS as readonly string[]).includes(name);
}
