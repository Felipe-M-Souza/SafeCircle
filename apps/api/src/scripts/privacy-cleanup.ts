import "../config/load-dotenv.js";
import type postgres from "postgres";
import { createDatabase, type Database } from "../infrastructure/database/client.js";
import { AUDIT_RETENTION_DAYS, deleteExpiredAuditEvents } from "../observability/audit.js";
import {
  LOCATION_RETENTION_DAYS,
  deleteExpiredLocationData,
} from "../modules/alerts/live-location.service.js";
import {
  CHECKIN_RETENTION_DAYS,
  deleteExpiredCheckins,
} from "../modules/checkins/checkins.service.js";
import { deleteExpiredJourneyLocationData } from "../modules/journeys/journey-live-location.service.js";
import {
  JOURNEY_RETENTION_DAYS,
  deleteExpiredJourneys,
} from "../modules/journeys/journeys.service.js";
import {
  OUTBOX_DEAD_RETENTION_DAYS,
  OUTBOX_PROCESSED_RETENTION_DAYS,
  deleteExpiredOutboxEvents,
} from "../outbox/outbox.service.js";
import {
  PUSH_DELIVERY_RETENTION_DAYS,
  deleteExpiredPushDeliveries,
} from "../modules/notifications/push-deliveries.service.js";
import { deleteExpiredDeviceStatusData } from "../modules/device-status/device-status.service.js";
import { DEVICE_STATUS_PARAMS } from "../modules/device-status/device-status.config.js";
import {
  AUTH_SESSION_RETENTION_DAYS,
  deleteExpiredAuthData,
} from "../modules/auth/sessions.service.js";

/**
 * Retenção consolidada de dados pessoais (Phase 11): `pnpm privacy:cleanup`.
 *
 * Encadeia todas as políticas de retenção existentes em uma execução só, para
 * que o cron de produção tenha um único ponto de entrada e um único lugar onde
 * falhar. Cada etapa é independente: uma falha não impede as demais de rodar,
 * mas o processo termina com código de saída diferente de zero e o nome da
 * etapa que falhou.
 *
 * Invariantes herdadas de cada política (ver `docs/privacy/retention-policy.md`):
 * nada ACTIVE, PENDING ou PROCESSING é removido; só o que já encerrou e passou
 * do prazo. O resumo mostra categoria e quantidade — nunca um dado individual.
 *
 * `--dry-run` (`pnpm privacy:cleanup:preview`) conta o que seria removido numa
 * transação somente de leitura, com os mesmos critérios — nada é alterado.
 *
 * Execuções concorrentes (cron + execução manual) são impedidas por um advisory
 * lock de sessão: quem não obtém o lock sai sem tocar em nada.
 */

export interface CleanupStep {
  name: string;
  run: (db: Database, now: Date) => Promise<Record<string, number>>;
}

export const CLEANUP_STEPS: CleanupStep[] = [
  {
    name: "localizacao_alertas",
    run: async (db, now) => {
      const summary = await deleteExpiredLocationData(db, now, LOCATION_RETENTION_DAYS);
      return { ...summary };
    },
  },
  {
    name: "checkins",
    run: async (db, now) => ({
      checkins: await deleteExpiredCheckins(db, now, CHECKIN_RETENTION_DAYS),
    }),
  },
  {
    name: "trajetos",
    run: async (db, now) => {
      const location = await deleteExpiredJourneyLocationData(db, now);
      const journeys = await deleteExpiredJourneys(db, now, JOURNEY_RETENTION_DAYS);
      return { ...location, journeys };
    },
  },
  {
    // ADR 0020: amostra sem renovação há 24 h e compartilhamentos encerrados há 30 dias.
    name: "status_aparelho",
    run: async (db, now) => {
      const summary = await deleteExpiredDeviceStatusData(db, now);
      return { ...summary };
    },
  },
  {
    name: "auditoria",
    run: async (db, now) => ({
      auditEvents: await deleteExpiredAuditEvents(db, now, AUDIT_RETENTION_DAYS),
    }),
  },
  {
    name: "outbox",
    run: async (db, now) => {
      const summary = await deleteExpiredOutboxEvents(db, now);
      return { ...summary };
    },
  },
  {
    // ADR 0023: 30 dias após o envio, como os eventos processados da outbox.
    name: "entregas_push",
    run: async (db, now) => ({ pushDeliveries: await deleteExpiredPushDeliveries(db, now) }),
  },
  {
    name: "autenticacao",
    run: async (db, now) => {
      const summary = await deleteExpiredAuthData(db, now, AUTH_SESSION_RETENTION_DAYS);
      return { ...summary };
    },
  },
];

export interface CleanupReport {
  results: Array<{ step: string; removed: Record<string, number> }>;
  failures: Array<{ step: string }>;
}

/** Executa todas as etapas; nunca lança — o chamador decide o exit code. */
export async function runPrivacyCleanup(
  db: Database,
  now: Date = new Date(),
  log: (message: string) => void = console.log,
  logError: (message: string) => void = console.error,
): Promise<CleanupReport> {
  const report: CleanupReport = { results: [], failures: [] };
  for (const step of CLEANUP_STEPS) {
    try {
      const removed = await step.run(db, now);
      report.results.push({ step: step.name, removed });
      const parts = Object.entries(removed).map(([category, total]) => `${category}=${total}`);
      log(`[ok]    ${step.name}: ${parts.join(", ")}`);
    } catch (error) {
      report.failures.push({ step: step.name });
      // Mensagem do erro, nunca o dado: um erro de banco pode citar uma linha.
      logError(
        `[falha] ${step.name}: ${error instanceof Error ? error.constructor.name : "erro desconhecido"}`,
      );
    }
  }
  return report;
}

// ------------------------------------------------------------ simulação ----

export interface CleanupPreview {
  /** Mesmas chaves e mesmas contagens que `runPrivacyCleanup` devolveria agora. */
  results: Array<{ step: string; removed: Record<string, number> }>;
  /** Linhas removidas (ou desvinculadas) por FK em cascata, além das contadas acima. */
  cascade: Record<string, number>;
  /** O que está em andamento e por isso nunca é tocado. */
  preserved: Record<string, number>;
}

const days = (now: Date, total: number): string =>
  new Date(now.getTime() - total * 24 * 60 * 60 * 1000).toISOString();

/**
 * Conta, com os mesmos critérios e na mesma ordem das etapas, o que a limpeza
 * removeria em `now`. Roda numa transação READ ONLY: o Postgres recusa
 * qualquer escrita, então a simulação não altera nada nem por engano.
 */
export async function previewPrivacyCleanup(
  sql: postgres.Sql,
  now: Date = new Date(),
): Promise<CleanupPreview> {
  const loc = days(now, LOCATION_RETENTION_DAYS);
  const checkin = days(now, CHECKIN_RETENTION_DAYS);
  const journey = days(now, JOURNEY_RETENTION_DAYS);
  const audit = days(now, AUDIT_RETENTION_DAYS);
  const outboxProcessed = days(now, OUTBOX_PROCESSED_RETENTION_DAYS);
  const outboxDead = days(now, OUTBOX_DEAD_RETENTION_DAYS);
  const push = days(now, PUSH_DELIVERY_RETENTION_DAYS);
  const auth = days(now, AUTH_SESSION_RETENTION_DAYS);
  const sampleCutoff = new Date(
    now.getTime() - DEVICE_STATUS_PARAMS.retentionSeconds * 1000,
  ).toISOString();
  const stopped = days(now, DEVICE_STATUS_PARAMS.stoppedRetentionDays);
  const nowIso = now.toISOString();

  return sql.begin("read only", async (tx) => {
    const one = async (query: Promise<Array<{ n: number }>>): Promise<number> =>
      (await query)[0]?.n ?? 0;

    // Mesmos conjuntos que as funções de retenção selecionam.
    const alertsExpired = tx`
      SELECT id FROM emergency_alerts
       WHERE status IN ('RESOLVED', 'CANCELLED')
         AND (resolved_at < ${loc}::timestamptz OR cancelled_at < ${loc}::timestamptz)`;
    const journeysLocExpired = tx`
      SELECT id FROM safe_journeys
       WHERE status IN ('ARRIVED', 'CANCELLED')
         AND (arrived_at < ${loc}::timestamptz OR cancelled_at < ${loc}::timestamptz)`;
    const journeysExpired = tx`
      SELECT id FROM safe_journeys
       WHERE status <> 'ACTIVE'
         AND coalesce(arrived_at, cancelled_at, overdue_at, updated_at) < ${journey}::timestamptz`;
    const sessionsExpired = tx`
      SELECT id FROM auth_sessions
       WHERE revoked_at < ${auth}::timestamptz OR expires_at < ${auth}::timestamptz`;

    const results: CleanupPreview["results"] = [
      {
        step: "localizacao_alertas",
        removed: {
          alerts: await one(tx`SELECT count(*)::int AS n FROM (${alertsExpired}) a`),
          updates: await one(
            tx`SELECT count(*)::int AS n FROM alert_location_updates WHERE alert_id IN (${alertsExpired})`,
          ),
          sessions: await one(
            tx`SELECT count(*)::int AS n FROM alert_location_sessions WHERE alert_id IN (${alertsExpired})`,
          ),
          initialLocations: await one(
            tx`SELECT count(*)::int AS n FROM alert_locations WHERE alert_id IN (${alertsExpired})`,
          ),
        },
      },
      {
        step: "checkins",
        removed: {
          checkins: await one(tx`
            SELECT count(*)::int AS n FROM safety_checkins
             WHERE status <> 'ACTIVE'
               AND coalesce(confirmed_at, cancelled_at, overdue_at, updated_at) < ${checkin}::timestamptz`),
        },
      },
      {
        step: "trajetos",
        removed: {
          updates: await one(
            tx`SELECT count(*)::int AS n FROM journey_location_updates WHERE journey_id IN (${journeysLocExpired})`,
          ),
          sessions: await one(
            tx`SELECT count(*)::int AS n FROM journey_location_sessions WHERE journey_id IN (${journeysLocExpired})`,
          ),
          journeys: await one(tx`SELECT count(*)::int AS n FROM (${journeysExpired}) j`),
        },
      },
      {
        // Trajetos removidos antes levam junto, por cascata, o status do aparelho.
        step: "status_aparelho",
        removed: {
          samplesExpired: await one(tx`
            SELECT count(*)::int AS n FROM activity_device_status
             WHERE status = 'ACTIVE' AND last_received_at IS NOT NULL
               AND last_received_at < ${sampleCutoff}::timestamptz
               AND (journey_id IS NULL OR journey_id NOT IN (${journeysExpired}))`),
          stoppedDeleted: await one(tx`
            SELECT count(*)::int AS n FROM activity_device_status
             WHERE status = 'STOPPED' AND stopped_at < ${stopped}::timestamptz
               AND (journey_id IS NULL OR journey_id NOT IN (${journeysExpired}))`),
        },
      },
      {
        step: "auditoria",
        removed: {
          auditEvents: await one(
            tx`SELECT count(*)::int AS n FROM audit_events WHERE created_at < ${audit}::timestamptz`,
          ),
        },
      },
      {
        step: "outbox",
        removed: {
          processed: await one(tx`
            SELECT count(*)::int AS n FROM outbox_events
             WHERE status = 'PROCESSED' AND processed_at IS NOT NULL
               AND processed_at < ${outboxProcessed}::timestamptz`),
          dead: await one(tx`
            SELECT count(*)::int AS n FROM outbox_events
             WHERE status = 'DEAD' AND dead_lettered_at IS NOT NULL
               AND dead_lettered_at < ${outboxDead}::timestamptz`),
        },
      },
      {
        step: "entregas_push",
        removed: {
          pushDeliveries: await one(
            tx`SELECT count(*)::int AS n FROM push_deliveries WHERE accepted_at < ${push}::timestamptz`,
          ),
        },
      },
      {
        step: "autenticacao",
        removed: {
          sessions: await one(tx`SELECT count(*)::int AS n FROM (${sessionsExpired}) s`),
          refreshHistory: await one(
            tx`SELECT count(*)::int AS n FROM auth_refresh_token_history WHERE expires_at < ${nowIso}::timestamptz`,
          ),
        },
      },
    ];

    const cascade: CleanupPreview["cascade"] = {
      journeyGroupLinks: await one(
        tx`SELECT count(*)::int AS n FROM safe_journey_groups WHERE journey_id IN (${journeysExpired})`,
      ),
      journeyLocationUpdates: await one(tx`
        SELECT count(*)::int AS n FROM journey_location_updates
         WHERE journey_id IN (${journeysExpired}) AND journey_id NOT IN (${journeysLocExpired})`),
      journeyLocationSessions: await one(tx`
        SELECT count(*)::int AS n FROM journey_location_sessions
         WHERE journey_id IN (${journeysExpired}) AND journey_id NOT IN (${journeysLocExpired})`),
      journeyDeviceStatus: await one(
        tx`SELECT count(*)::int AS n FROM activity_device_status WHERE journey_id IN (${journeysExpired})`,
      ),
      sessionRefreshHistory: await one(tx`
        SELECT count(*)::int AS n FROM auth_refresh_token_history
         WHERE session_id IN (${sessionsExpired}) AND expires_at >= ${nowIso}::timestamptz`),
      // `autenticacao` roda por último: linhas que `trajetos` (cascata) ou
      // `status_aparelho` já removeram não chegam a ser desvinculadas.
      deviceStatusSessionUnlinked: await one(tx`
        SELECT count(*)::int AS n FROM activity_device_status
         WHERE source_session_id IN (${sessionsExpired})
           AND (journey_id IS NULL OR journey_id NOT IN (${journeysExpired}))
           AND NOT (status = 'STOPPED' AND stopped_at IS NOT NULL AND stopped_at < ${stopped}::timestamptz)`),
    };

    const preserved: CleanupPreview["preserved"] = {
      alertsActive: await one(
        tx`SELECT count(*)::int AS n FROM emergency_alerts WHERE status = 'ACTIVE'`,
      ),
      checkinsActive: await one(
        tx`SELECT count(*)::int AS n FROM safety_checkins WHERE status = 'ACTIVE'`,
      ),
      journeysActive: await one(
        tx`SELECT count(*)::int AS n FROM safe_journeys WHERE status = 'ACTIVE'`,
      ),
      deviceStatusActive: await one(
        tx`SELECT count(*)::int AS n FROM activity_device_status WHERE status = 'ACTIVE'`,
      ),
      outboxPendingOrProcessing: await one(
        tx`SELECT count(*)::int AS n FROM outbox_events WHERE status IN ('PENDING', 'PROCESSING')`,
      ),
    };

    return { results, cascade, preserved };
  });
}

// ------------------------------------------------------------- execução ----

/** Chave do advisory lock: estável entre processos e versões. */
export const PRIVACY_CLEANUP_LOCK = "safecircle.privacy_cleanup";

/**
 * Executa `task` segurando o advisory lock da limpeza numa conexão reservada
 * (lock de sessão vale para todas as etapas, mesmo com pool). Se outra
 * execução já o segura, não executa e devolve `acquired: false`.
 */
export async function withCleanupLock<T>(
  sql: postgres.Sql,
  task: () => Promise<T>,
): Promise<{ acquired: false } | { acquired: true; value: T }> {
  const connection = await sql.reserve();
  try {
    const [row] = await connection<{ locked: boolean }[]>`
      SELECT pg_try_advisory_lock(hashtext(${PRIVACY_CLEANUP_LOCK})) AS locked`;
    if (!row?.locked) return { acquired: false };
    try {
      return { acquired: true, value: await task() };
    } finally {
      await connection`SELECT pg_advisory_unlock(hashtext(${PRIVACY_CLEANUP_LOCK}))`;
    }
  } finally {
    connection.release();
  }
}

/** Uma linha JSON por evento: o Railway indexa o campo `event`. */
const emit = (event: string, fields: Record<string, unknown> = {}): void => {
  console.log(JSON.stringify({ event, ...fields }));
};

async function main(argv: string[]): Promise<void> {
  // Só a conexão é necessária: o cron não recebe segredos da API (JWT, push, e-mail).
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL não definida. Configure o `.env` e rode `pnpm db:start`.");
    process.exit(1);
  }

  const dryRun = argv.includes("--dry-run");
  const handle = createDatabase(databaseUrl);
  const startedAt = Date.now();
  try {
    if (dryRun) {
      const preview = await previewPrivacyCleanup(handle.sql);
      emit("privacy_cleanup_preview", { ...preview });
      return;
    }

    const outcome = await withCleanupLock(handle.sql, async () => {
      emit("privacy_cleanup_started");
      return runPrivacyCleanup(handle.db);
    });
    if (!outcome.acquired) {
      emit("privacy_cleanup_skipped", { reason: "outra_execucao_em_andamento" });
      return;
    }
    const report = outcome.value;
    const durationMs = Date.now() - startedAt;
    if (report.failures.length > 0) {
      emit("privacy_cleanup_failed", {
        durationMs,
        failedSteps: report.failures.map((failure) => failure.step),
        results: report.results,
      });
      process.exitCode = 1;
      return;
    }
    emit("privacy_cleanup_completed", { durationMs, results: report.results });
  } finally {
    await handle.close();
  }
}

// Só executa quando chamado como script; os testes importam as funções.
const invokedDirectly =
  process.argv[1] !== undefined &&
  /privacy-cleanup\.(ts|js)$/.test(process.argv[1].replace(/\\/g, "/"));
if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      JSON.stringify({
        event: "privacy_cleanup_crashed",
        errorType: error instanceof Error ? error.constructor.name : "erro desconhecido",
      }),
    );
    process.exit(1);
  });
}
