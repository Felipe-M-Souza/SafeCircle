import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { FakeEmailProvider } from "../../src/infrastructure/email/fake-email-provider.js";
import type { EmailProvider } from "../../src/infrastructure/email/email-provider.js";
import { FakePushProvider } from "../../src/infrastructure/push/fake-push-provider.js";
import type { PushProvider } from "../../src/infrastructure/push/push-provider.js";
import { getTestDatabaseUrl } from "./test-db.js";
import type { BuildAppOptions } from "../../src/app.js";

export interface TestAppOptions {
  /** Padrão: um FakePushProvider novo (nenhum teste chama a API real da Expo). */
  pushProvider?: PushProvider;
  /** Padrão: um FakeEmailProvider novo (nenhum teste abre conexão SMTP). */
  emailProvider?: EmailProvider;
  /** Phase 9: habilita /metrics nesta instância. */
  metricsEnabled?: boolean;
  /** Phase 9: exige Bearer em /metrics. */
  metricsToken?: string;
  /** Phase 9: registra a rota sintética de erro interno (só em NODE_ENV=test). */
  exposeTestErrorRoute?: boolean;
  /** Habilita o logger real (testes de redaction capturam a saída). */
  logger?: boolean;
  /** Phase 10: inicia o worker da outbox (padrão: desligado; use runOnce()). */
  outboxWorkerAutoStart?: boolean;
  /** ADR 0019: liga o escalonamento e injeta relógio (padrão: config do ambiente). */
  sosEscalation?: BuildAppOptions["sosEscalation"];
  /** ADR 0020: liga o status do aparelho e injeta relógio (padrão: config do ambiente). */
  deviceStatus?: BuildAppOptions["deviceStatus"];
  /** ADR 0021: liga/desliga a criação de trajetos com vários grupos. */
  multiGroupJourneys?: BuildAppOptions["multiGroupJourneys"];
  /** ADR 0022: liga/desliga a foto de perfil e injeta o limite de concorrência. */
  profilePhotos?: BuildAppOptions["profilePhotos"];
  /** Phase 11: tetos reais de rate limit (padrão: relaxados em NODE_ENV=test). */
  rateLimitProfile?: BuildAppOptions["rateLimitProfile"];
  /** Outro banco (ex.: teste de migration com banco próprio). Padrão: o de testes. */
  databaseUrl?: string;
}

/**
 * Constrói uma instância da API apontando para o banco de testes.
 * NODE_ENV=test (definido pelo Vitest) desativa o rate limit para evitar flakiness.
 */
export async function createTestApp(options: TestAppOptions = {}): Promise<FastifyInstance> {
  const app = await buildApp({
    logger: options.logger ?? false,
    databaseUrl: options.databaseUrl ?? getTestDatabaseUrl(),
    pushProvider: options.pushProvider ?? new FakePushProvider(),
    emailProvider: options.emailProvider ?? new FakeEmailProvider(),
    metricsEnabled: options.metricsEnabled,
    metricsToken: options.metricsToken,
    exposeTestErrorRoute: options.exposeTestErrorRoute,
    // Os testes controlam a entrega via app.outboxWorker.runOnce().
    outboxWorkerAutoStart: options.outboxWorkerAutoStart ?? false,
    // Os testes controlam o vencimento via app.checkinScheduler.runOnce().
    checkinSchedulerAutoStart: false,
    // Os testes controlam o vencimento via app.journeyScheduler.runOnce().
    journeySchedulerAutoStart: false,
    // Os testes controlam o escalonamento via app.sosEscalationScheduler.runOnce().
    sosEscalationSchedulerAutoStart: false,
    sosEscalation: options.sosEscalation,
    // Os testes controlam a varredura via app.deviceStatusScheduler.runOnce().
    deviceStatusSchedulerAutoStart: false,
    deviceStatus: options.deviceStatus,
    multiGroupJourneys: options.multiGroupJourneys,
    profilePhotos: options.profilePhotos,
    rateLimitProfile: options.rateLimitProfile,
  });
  await app.ready();
  return app;
}
