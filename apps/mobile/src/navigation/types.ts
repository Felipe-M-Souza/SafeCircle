export type Screen =
  | { name: "home" }
  | { name: "groups" }
  | { name: "createGroup" }
  | { name: "groupDetails"; groupId: string }
  | { name: "invite"; groupId: string; groupName: string }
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
