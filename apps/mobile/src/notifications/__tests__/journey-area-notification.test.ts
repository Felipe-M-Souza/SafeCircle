import {
  JOURNEY_AREA_ENTERED_NOTIFICATION_TYPE,
  JOURNEY_OVERDUE_NOTIFICATION_TYPE,
  parseNotificationData,
} from "../notifications.service";

/**
 * Locais Seguros v1: push "Chegou perto do destino". O payload traz só IDs
 * (nunca coordenadas, raio ou endereço) e o toque abre o trajeto — igual ao
 * trajeto atrasado.
 */
describe("Notificação de entrada na área do destino", () => {
  it("interpreta o payload e descarta qualquer campo extra", () => {
    expect(
      parseNotificationData({
        type: JOURNEY_AREA_ENTERED_NOTIFICATION_TYPE,
        journeyId: "j-1",
        groupId: "g-1",
        latitude: -23.5,
        longitude: -46.6,
      }),
    ).toEqual({ type: JOURNEY_AREA_ENTERED_NOTIFICATION_TYPE, journeyId: "j-1", groupId: "g-1" });
    expect(parseNotificationData({ type: JOURNEY_AREA_ENTERED_NOTIFICATION_TYPE })).toBeNull();
    expect(
      parseNotificationData({ type: JOURNEY_AREA_ENTERED_NOTIFICATION_TYPE, journeyId: "" }),
    ).toBeNull();
  });

  it("trajeto atrasado continua funcionando", () => {
    expect(
      parseNotificationData({ type: JOURNEY_OVERDUE_NOTIFICATION_TYPE, journeyId: "j-2" }),
    ).toEqual({ type: JOURNEY_OVERDUE_NOTIFICATION_TYPE, journeyId: "j-2" });
  });
});
