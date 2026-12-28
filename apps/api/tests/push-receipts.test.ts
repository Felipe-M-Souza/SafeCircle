import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp } from "./helpers/app.js";
import { drainOutbox } from "./helpers/outbox.js";
import { createCleaner } from "./helpers/test-db.js";
import { authHeaders, registerUser, type TestUser } from "./helpers/auth.js";
import { addMember, createGroup } from "./helpers/groups.js";
import { postAlert } from "./helpers/alerts.js";
import { registerActiveDevice } from "./helpers/push.js";
import { FakePushProvider } from "../src/infrastructure/push/fake-push-provider.js";
import { fingerprintToken } from "../src/infrastructure/push/push-provider.js";
import { deleteExpiredPushDeliveries } from "../src/modules/notifications/push-deliveries.service.js";
import {
  checkDueReceipts,
  nextReceiptCheckAt,
  RECEIPT_GIVE_UP_MS,
} from "../src/modules/notifications/push-receipts.service.js";

/** Recibos de push (ADR 0023). Provedor falso e tokens sintéticos. */

const cleaner = createCleaner();
const push = new FakePushProvider();
let app: FastifyInstance;
let creator: TestUser;
let member: TestUser;
let groupId: string;
let token: string;
let deviceId: string;

interface DeliveryRow {
  status: string;
  error_code: string | null;
  token_fingerprint: string;
  receipt_attempts: number;
  next_check_at: Date | null;
}

const deliveries = () =>
  cleaner.sql<DeliveryRow[]>`SELECT * FROM push_deliveries ORDER BY accepted_at`;
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const check = (now: Date) =>
  checkDueReceipts({ db: app.db, pushProvider: push, log: app.log }, now, 100);

async function isActive(): Promise<boolean> {
  const [row] = await cleaner.sql<{ is_active: boolean }[]>`
    SELECT is_active FROM push_devices WHERE device_id = ${deviceId}`;
  return row?.is_active ?? false;
}

async function sendAlert(): Promise<string> {
  const res = await postAlert(app, creator, { groupId });
  expect(res.statusCode).toBe(201);
  await drainOutbox(app);
  return res.json().id as string;
}

beforeAll(async () => {
  app = await createTestApp({ pushProvider: push });
});
afterAll(async () => {
  await app.close();
  await cleaner.close();
});
beforeEach(async () => {
  await cleaner.truncate();
  push.reset();
  creator = await registerUser(app);
  member = await registerUser(app);
  groupId = await createGroup(app, creator);
  await addMember(app, creator, groupId, member);
  ({ token, deviceId } = await registerActiveDevice(app, member));
  await drainOutbox(app);
  push.reset();
  await cleaner.sql`DELETE FROM push_deliveries`;
});

describe("Recibos de push", () => {
  it("aceito pela Expo não é entregue: fica ACCEPTED até o recibo, sem guardar o token", async () => {
    await sendAlert();
    const [row] = await deliveries();
    expect(row).toMatchObject({
      status: "ACCEPTED",
      token_fingerprint: fingerprintToken(token),
      receipt_attempts: 0,
    });
    expect(JSON.stringify(await deliveries())).not.toContain(token);
  });

  it("não consulta antes da hora; recibo ok vira PROVIDER_ACCEPTED e encerra", async () => {
    await sendAlert();
    push.setReceipt(token, "ok");
    expect(await check(new Date())).toEqual([]);
    expect(push.receiptRequests).toHaveLength(0);

    expect(await check(minutesFromNow(1))).toMatchObject([{ result: "provider_accepted" }]);
    expect((await deliveries())[0]).toMatchObject({
      status: "PROVIDER_ACCEPTED",
      next_check_at: null,
    });
    expect(await check(minutesFromNow(600))).toEqual([]);
    expect(push.receiptRequests).toHaveLength(1);
  });

  it("credencial recusada vira FAILED, mantém o aparelho e o alerta ativos", async () => {
    const alertId = await sendAlert();
    push.setReceipt(token, "failed", "InvalidCredentials");
    expect(await check(minutesFromNow(1))).toMatchObject([
      { result: "failed", errorCode: "InvalidCredentials" },
    ]);
    expect((await deliveries())[0]).toMatchObject({
      status: "FAILED",
      error_code: "InvalidCredentials",
    });
    expect(await isActive()).toBe(true);

    const alert = await app.inject({
      method: "GET",
      url: `/alerts/${alertId}`,
      headers: authHeaders(member),
    });
    expect(alert.json().status).toBe("ACTIVE");
    // Um recibo com erro nunca reenvia o aviso.
    await drainOutbox(app);
    expect(push.recipients).toEqual([token]);
  });

  it("DeviceNotRegistered no recibo desativa o aparelho", async () => {
    await sendAlert();
    push.setReceipt(token, "invalidToken", "DeviceNotRegistered");
    expect(await check(minutesFromNow(1))).toMatchObject([{ result: "invalid_token" }]);
    expect(await isActive()).toBe(false);
  });

  it("token trocado depois do envio: o recibo antigo não desativa o novo", async () => {
    await sendAlert();
    push.setReceipt(token, "invalidToken", "DeviceNotRegistered");
    await registerActiveDevice(app, member, { deviceId });
    await check(minutesFromNow(1));
    expect(await isActive()).toBe(true);
  });

  it("sem recibo ou com a Expo fora do ar: tenta de novo com espera crescente", async () => {
    await sendAlert();
    push.failNextReceipts();
    const first = minutesFromNow(1);
    expect(await check(first)).toEqual([]);
    let [row] = await deliveries();
    expect(row).toMatchObject({ status: "ACCEPTED", receipt_attempts: 1 });
    expect(row!.next_check_at!.getTime() - first.getTime()).toBe(2 * 60_000);

    const second = minutesFromNow(4);
    expect(await check(second)).toEqual([]);
    [row] = await deliveries();
    expect(row).toMatchObject({ status: "ACCEPTED", receipt_attempts: 2 });
    expect(row!.next_check_at!.getTime() - second.getTime()).toBe(15 * 60_000);
  });

  it("recibo que nunca aparece vira UNKNOWN, nunca sucesso", async () => {
    await sendAlert();
    const late = new Date(Date.now() + RECEIPT_GIVE_UP_MS + 60_000);
    expect(await check(late)).toMatchObject([{ result: "unknown", errorCode: "ReceiptNotFound" }]);
    expect((await deliveries())[0]).toMatchObject({ status: "UNKNOWN" });
  });

  it("a última consulta cai antes de a Expo apagar o recibo, mesmo após várias falhas", async () => {
    const acceptedAt = new Date("2026-12-27T00:00:00Z");
    const deadline = acceptedAt.getTime() + RECEIPT_GIVE_UP_MS;
    let now = new Date(acceptedAt.getTime() + 30_000);
    for (let attempts = 0; now.getTime() < deadline; attempts += 1) {
      const next = nextReceiptCheckAt(acceptedAt, attempts, now);
      expect(next.getTime()).toBeGreaterThan(now.getTime());
      now = next;
    }
    expect(now.getTime()).toBe(deadline);
  });

  it("Expo fora do ar na última consulta: insiste e ainda aproveita o recibo", async () => {
    await sendAlert();
    push.setReceipt(token, "failed", "InvalidCredentials");
    push.failNextReceipts();
    const last = new Date(Date.now() + RECEIPT_GIVE_UP_MS + 60_000);
    expect(await check(last)).toEqual([]);
    expect(await check(new Date(last.getTime() + 3 * 60_000))).toMatchObject([
      { result: "failed", errorCode: "InvalidCredentials" },
    ]);
  });

  it("duas consultas simultâneas não resolvem a mesma entrega duas vezes", async () => {
    await sendAlert();
    push.setReceipt(token, "ok");
    const now = minutesFromNow(1);
    const results = await Promise.all([check(now), check(now)]);
    expect(results.flat()).toHaveLength(1);
  });

  it("retenção apaga só o que passou de 30 dias; excluir o aparelho apaga as entregas", async () => {
    await sendAlert();
    expect(await deleteExpiredPushDeliveries(app.db)).toBe(0);
    expect(await deleteExpiredPushDeliveries(app.db, minutesFromNow(31 * 24 * 60))).toBe(1);

    await cleaner.sql`DELETE FROM emergency_alerts`;
    await sendAlert();
    expect(await deliveries()).toHaveLength(1);
    await cleaner.sql`DELETE FROM push_devices WHERE device_id = ${deviceId}`;
    expect(await deliveries()).toHaveLength(0);
  });

  it("o verificador do servidor existe e não roda sozinho nos testes", async () => {
    expect(app.pushReceiptChecker.isStarted()).toBe(false);
    expect(await app.pushReceiptChecker.runOnce()).toBe(0);
  });
});
