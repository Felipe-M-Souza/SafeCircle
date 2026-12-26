#!/usr/bin/env node
/**
 * Consistência das migrations da API: `pnpm db:migrations:check`.
 *
 * Complementa o `drizzle-kit check` (que só procura colisões entre snapshots)
 * com duas verificações que ele não faz:
 *
 * 1. Estrutura de `apps/api/drizzle` (sem banco):
 *    - journal com dialeto e versão esperados, `idx` em sequência 0..n-1,
 *      `tag` única com prefixo igual ao `idx`, `when` crescente;
 *    - cada entrada do journal tem seu `.sql` e seu `meta/NNNN_snapshot.json`;
 *    - nenhum `.sql` ou snapshot fora do journal (o migrador os ignoraria);
 *    - snapshots encadeados: o primeiro parte do id zero, cada `prevId` é o
 *      `id` do anterior, ids únicos.
 *
 * 2. Schema sem migration correspondente: roda `drizzle-kit generate` sobre
 *    uma CÓPIA da pasta de migrations, num diretório temporário fora do
 *    repositório. Falha se ele produzir qualquer arquivo novo ou alterado, ou se
 *    não confirmar explicitamente que não há nada a gerar (ex.: abortou numa
 *    pergunta de rename, que exige decisão humana).
 *    Nada no repositório é escrito; a cópia é apagada no fim.
 *
 * Não acessa banco nem precisa de segredo. Não corrige nada: só aponta.
 *
 * Opção (para testes da própria verificação):
 *   --api-dir <caminho>   pacote da API a verificar (padrão: apps/api)
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const apiDirArg = argv.indexOf("--api-dir");
const apiDir = path.resolve(apiDirArg >= 0 ? argv[apiDirArg + 1] : "apps/api");
const migrationsDir = path.join(apiDir, "drizzle");
const metaDir = path.join(migrationsDir, "meta");
const schemaFile = path.join(apiDir, "src/infrastructure/database/schema.ts");

const ZERO_ID = "00000000-0000-0000-0000-000000000000";
const GENERATE_TIMEOUT_MS = 180_000;
/** Mensagem do drizzle-kit quando o schema bate com o último snapshot. */
const NOTHING_TO_GENERATE = /No schema changes, nothing to migrate/;

/** @type {string[]} */
const errors = [];
const fail = (message) => errors.push(message);

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`${path.relative(apiDir, file)}: JSON ilegível (${error.message})`);
    return undefined;
  }
}

function checkStructure() {
  const journal = readJson(path.join(metaDir, "_journal.json"));
  if (!journal) return;
  if (journal.dialect !== "postgresql") fail(`journal: dialect "${journal.dialect}"`);
  if (!Array.isArray(journal.entries) || journal.entries.length === 0) {
    fail("journal: sem entradas");
    return;
  }

  const tags = new Set();
  let previousWhen = -Infinity;
  journal.entries.forEach((entry, position) => {
    const where = `journal[${position}] (${entry.tag})`;
    if (entry.idx !== position) fail(`${where}: idx ${entry.idx}, esperado ${position}`);
    if (typeof entry.tag !== "string" || !entry.tag) {
      fail(`${where}: tag ausente`);
      return;
    }
    if (tags.has(entry.tag)) fail(`${where}: tag repetida`);
    tags.add(entry.tag);
    const prefix = String(position).padStart(4, "0");
    if (!entry.tag.startsWith(`${prefix}_`)) fail(`${where}: tag não começa com ${prefix}_`);
    if (entry.version !== journal.version) {
      fail(`${where}: version ${entry.version}, journal ${journal.version}`);
    }
    if (!(entry.when > previousWhen)) fail(`${where}: when não é crescente`);
    previousWhen = entry.when;
    if (!existsSync(path.join(migrationsDir, `${entry.tag}.sql`))) {
      fail(`${where}: falta drizzle/${entry.tag}.sql`);
    }
    if (!existsSync(path.join(metaDir, `${prefix}_snapshot.json`))) {
      fail(`${where}: falta drizzle/meta/${prefix}_snapshot.json`);
    }
  });

  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"))) {
    if (!tags.has(file.slice(0, -4))) fail(`drizzle/${file}: migration fora do journal`);
  }

  const snapshotFiles = readdirSync(metaDir)
    .filter((f) => f.endsWith("_snapshot.json"))
    .sort();
  const expected = journal.entries.map((_, i) => `${String(i).padStart(4, "0")}_snapshot.json`);
  for (const file of snapshotFiles) {
    if (!expected.includes(file)) fail(`drizzle/meta/${file}: snapshot fora do journal`);
  }

  let previousId = ZERO_ID;
  const ids = new Set();
  for (const file of expected) {
    const full = path.join(metaDir, file);
    if (!existsSync(full)) continue;
    const snapshot = readJson(full);
    if (!snapshot) continue;
    if (snapshot.dialect !== journal.dialect) fail(`meta/${file}: dialect "${snapshot.dialect}"`);
    if (ids.has(snapshot.id)) fail(`meta/${file}: id repetido`);
    ids.add(snapshot.id);
    if (snapshot.prevId !== previousId) {
      fail(`meta/${file}: prevId não aponta para o snapshot anterior`);
    }
    previousId = snapshot.id;
  }
}

/** Mapa nome-relativo → hash de todos os arquivos de um diretório. */
function fingerprint(dir, base = dir, out = new Map()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) fingerprint(full, base, out);
    else {
      const hash = createHash("sha256").update(readFileSync(full)).digest("hex");
      out.set(path.relative(base, full).split(path.sep).join("/"), hash);
    }
  }
  return out;
}

function checkSchemaDrift() {
  const require = createRequire(path.join(apiDir, "package.json"));
  let drizzleKitBin;
  try {
    drizzleKitBin = path.join(path.dirname(require.resolve("drizzle-kit")), "bin.cjs");
  } catch {
    fail("drizzle-kit não encontrado nas dependências da API");
    return;
  }

  const workDir = mkdtempSync(path.join(os.tmpdir(), "safecircle-migrations-check-"));
  try {
    const copy = path.join(workDir, "drizzle");
    cpSync(migrationsDir, copy, { recursive: true });
    const before = fingerprint(copy);
    // Config mínima, sem import: o schema real do repositório, saída na cópia.
    writeFileSync(
      path.join(workDir, "drizzle.config.mjs"),
      `export default ${JSON.stringify({
        dialect: "postgresql",
        schema: schemaFile.split(path.sep).join("/"),
        out: "./drizzle",
      })};\n`,
    );
    const result = spawnSync(
      process.execPath,
      [drizzleKitBin, "generate", "--config", "drizzle.config.mjs"],
      {
        cwd: workDir,
        // Sem TTY: se o drizzle-kit precisar perguntar algo (ex.: a coluna foi
        // renomeada ou removida?), ele aborta. Atenção: o drizzle-kit 0.31 sai
        // com código 0 mesmo abortando, por isso o sucesso abaixo exige a
        // mensagem explícita de "nada a gerar", e não só o exit code.
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        timeout: GENERATE_TIMEOUT_MS,
      },
    );
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    const after = fingerprint(copy);
    const changed = [...after.keys()].filter((file) => before.get(file) !== after.get(file));
    const removed = [...before.keys()].filter((file) => !after.has(file));
    if (changed.length > 0 || removed.length > 0) {
      fail(
        "schema.ts difere da última migration: rode `pnpm --filter @safecircle/api db:generate` " +
          `e versione o resultado. Arquivos que o drizzle-kit geraria/alteraria: ${[
            ...changed,
            ...removed,
          ].join(", ")}`,
      );
      return;
    }
    // Falha fechada: qualquer saída diferente de "nada a gerar" reprova.
    const nothingToGenerate = NOTHING_TO_GENERATE.test(output) && !/\bError\b/.test(output);
    if (result.error || result.status !== 0 || !nothingToGenerate) {
      const reason =
        result.error?.code === "ETIMEDOUT"
          ? "timeout"
          : result.status !== 0
            ? `exit ${result.status}`
            : "sem confirmação de que não há nada a gerar (pediu interação ou falhou)";
      fail(
        `drizzle-kit generate não confirmou o schema: ${reason}. Rode ` +
          "`pnpm --filter @safecircle/api db:generate` localmente e versione a migration.",
      );
      console.error(output.trim().split("\n").slice(-12).join("\n"));
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

checkStructure();
if (errors.length === 0) checkSchemaDrift();

if (errors.length > 0) {
  console.error("✖ migrations inconsistentes:");
  for (const message of errors) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(
  "Migrations OK: journal, .sql e snapshots consistentes; schema sem migration pendente.",
);
