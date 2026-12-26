#!/usr/bin/env node
/**
 * Cobertura do CI: `pnpm ci:coverage`.
 *
 * Falha se alguma etapa obrigatória do `pnpm release:check`
 * (`scripts/release-steps.mjs`) não for executada pelo workflow
 * `.github/workflows/ci.yml`, ou se o workflow puder ignorar uma falha. Assim
 * uma etapa nova no release:check não fica só local sem que alguém perceba.
 *
 * Exige no workflow:
 *   - `pnpm install --frozen-lockfile`;
 *   - um passo `run: <comando>` para cada etapa com passo próprio;
 *   - `run: pnpm validate`, e o script `validate` chamando `pnpm run <script>`
 *     para cada etapa marcada como "validate";
 *   - nenhum `continue-on-error`, `|| true` / `|| exit 0` ou passo condicional (`if:`);
 *   - o script de cada etapa existir no package.json da raiz.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { RELEASE_STEPS } from "./release-steps.mjs";

const argv = process.argv.slice(2);
const workflowArg = argv.indexOf("--workflow");
const workflowFile = path.resolve(
  workflowArg >= 0 ? argv[workflowArg + 1] : ".github/workflows/ci.yml",
);
const packageJson = JSON.parse(readFileSync(path.resolve("package.json"), "utf8"));
const workflow = readFileSync(workflowFile, "utf8").replace(/\r\n/g, "\n");

/** Comandos de todos os passos `run:` de uma linha do workflow. */
const runCommands = workflow
  .split("\n")
  .map((line) => /^\s*(?:-\s+)?run:\s*(.+?)\s*$/.exec(line)?.[1])
  .filter(Boolean);

const errors = [];
const hasRun = (command) => runCommands.includes(command);

if (!hasRun("pnpm install --frozen-lockfile")) {
  errors.push("CI não instala com `pnpm install --frozen-lockfile`");
}
if (/continue-on-error/.test(workflow)) errors.push("CI usa continue-on-error");
if (/\|\|\s*(true|exit 0|:)\b/.test(workflow)) errors.push("CI ignora falha com `|| true`");
// Um passo condicional pode ser pulado sem deixar o job vermelho.
if (/^\s*(?:-\s+)?if:/m.test(workflow)) errors.push("CI tem passo condicional (if:)");

const validateScript = packageJson.scripts?.validate ?? "";
const validateCalls = new Set(
  [...validateScript.matchAll(/pnpm run (\S+)/g)].map((match) => match[1]),
);

const rows = [];
for (const step of RELEASE_STEPS) {
  let covered;
  if (!packageJson.scripts?.[step.script]) {
    errors.push(`script "${step.script}" (${step.name}) não existe no package.json`);
  }
  if (step.ci === "validate") {
    covered = hasRun("pnpm validate") && validateCalls.has(step.script);
    if (!covered) errors.push(`${step.name}: não roda no CI via \`pnpm validate\``);
  } else {
    covered = hasRun(step.ci);
    if (!covered) errors.push(`${step.name}: CI não tem o passo \`run: ${step.ci}\``);
  }
  rows.push(
    `${covered ? "OK  " : "FALTA"}  ${step.name}  ←  ${step.ci === "validate" ? `pnpm validate → pnpm run ${step.script}` : step.ci}`,
  );
}

console.log(rows.join("\n"));
if (errors.length > 0) {
  console.error("\n✖ release:check tem etapa obrigatória fora do CI:");
  for (const message of errors) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(`\nCI cobre as ${RELEASE_STEPS.length} etapas obrigatórias do release:check.`);
