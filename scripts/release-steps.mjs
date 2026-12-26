/**
 * Etapas obrigatórias do Release Candidate: fonte única para
 * `scripts/release-check.mjs` (roda localmente) e `scripts/ci-coverage-check.mjs`
 * (prova que o CI do GitHub roda cada uma delas).
 *
 * Cada etapa é um script do `package.json` da raiz. `ci` diz como o workflow
 * `.github/workflows/ci.yml` a executa:
 *   - "validate": dentro de `pnpm validate` (que precisa chamar `pnpm run <script>`);
 *   - qualquer outro texto: um passo `run: <texto>` próprio no workflow.
 *
 * Etapa nova aqui sem passo correspondente no CI faz `pnpm ci:coverage` falhar.
 */

/**
 * @typedef {object} ReleaseStep
 * @property {string} name     nome exibido no resumo
 * @property {string} script   script do package.json da raiz
 * @property {string} ci       "validate" ou o comando exato do passo no CI
 * @property {"tests" | "e2e"} [skippable] opção local que pode pulá-la
 */

/** @type {ReleaseStep[]} */
export const RELEASE_STEPS = [
  { name: "lint", script: "lint", ci: "validate" },
  { name: "format:check", script: "format:check", ci: "validate" },
  { name: "typecheck", script: "typecheck", ci: "validate" },
  { name: "test (API + mobile)", script: "test", ci: "validate", skippable: "tests" },
  { name: "build", script: "build", ci: "validate" },
  { name: "security:audit", script: "security:audit", ci: "pnpm security:audit" },
  { name: "db:check", script: "db:check", ci: "pnpm db:check" },
  {
    name: "migrations consistentes (drizzle-kit check)",
    script: "db:drizzle-check",
    ci: "pnpm db:drizzle-check",
  },
  {
    name: "migrations: journal, snapshots e schema sem migration",
    script: "db:migrations:check",
    ci: "pnpm db:migrations:check",
  },
  { name: "cobertura do CI (release:check ⊆ CI)", script: "ci:coverage", ci: "pnpm ci:coverage" },
  { name: "release:blockers", script: "release:blockers", ci: "pnpm release:blockers" },
  { name: "e2e:api", script: "e2e:api", ci: "pnpm e2e:api", skippable: "e2e" },
];
