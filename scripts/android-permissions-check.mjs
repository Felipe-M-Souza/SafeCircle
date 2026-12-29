#!/usr/bin/env node
/**
 * Confere as permissões do manifest Android FINAL (mesclado pelo Gradle).
 *
 * O `app.json` não basta: bibliotecas e o modelo da Expo acrescentam permissões
 * que só aparecem depois da mesclagem. Uma permissão nova precisa passar por
 * revisão (e pela declaração da Play Console) antes de chegar à loja.
 *
 * Também confere os recursos de hardware que precisam ficar opcionais: a
 * permissão CAMERA faz a Play Store exigir câmera, a menos que o manifest
 * declare `<uses-feature android:required="false">`.
 *
 * Uso: node scripts/android-permissions-check.mjs <manifest> [<manifest-base>]
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [manifestPath, basePath] = process.argv.slice(2);
if (!manifestPath) {
  console.error("Uso: android-permissions-check.mjs <manifest> [<manifest-base>]");
  process.exit(2);
}

// Comentários casam na primeira alternativa e saem sem nome capturado.
const COMMENT_OR_PERMISSION =
  /<!--[\s\S]*?-->|<uses-permission(?:-sdk-23)?\b[^>]*?android:name="([^"]+)"/g;

function permissionsOf(path) {
  const names = [...readFileSync(path, "utf8").matchAll(COMMENT_OR_PERMISSION)]
    .map((match) => match[1])
    .filter(Boolean);
  return [...new Set(names)].sort();
}

const USES_FEATURE = /<!--[\s\S]*?-->|<uses-feature\b[^>]*>/g;
const attr = (tag, name) => tag.match(new RegExp(`android:${name}="([^"]*)"`))?.[1];

/** Recursos declarados: nome → obrigatório? (sem o atributo, o Android assume true). */
function featuresOf(path) {
  const features = new Map();
  for (const [tag] of readFileSync(path, "utf8").matchAll(USES_FEATURE)) {
    if (tag.startsWith("<!--")) continue;
    const name = attr(tag, "name");
    if (name) features.set(name, attr(tag, "required") !== "false");
  }
  return features;
}

const diff = (a, b) => a.filter((item) => !b.includes(item));
const list = (items) =>
  items.length ? items.map((item) => `  ${item}`).join("\n") : "  (nenhuma)";

const actual = permissionsOf(manifestPath);
if (actual.length === 0) {
  console.error("Nenhuma permissão lida: o manifest está errado ou vazio.");
  process.exit(1);
}
console.log(`Permissões no manifest final: ${actual.length}\n${list(actual)}`);

if (basePath) {
  const base = permissionsOf(basePath);
  console.log(`\nComparação com a base (${base.length} permissões)`);
  console.log(`Entraram:\n${list(diff(actual, base))}\nSaíram:\n${list(diff(base, actual))}`);
}

const expectedFile = fileURLToPath(import.meta.resolve("../apps/mobile/android-permissions.json"));
const reviewed = JSON.parse(readFileSync(expectedFile, "utf8"));
const expected = reviewed.release;
const added = diff(actual, expected);
const missing = diff(expected, actual);
if (added.length > 0 || missing.length > 0) {
  console.error("\nDiverge de apps/mobile/android-permissions.json.");
  console.error(`Sem revisão:\n${list(added)}\nEsperadas e ausentes:\n${list(missing)}`);
  process.exit(1);
}
console.log("\nIgual à lista revisada.");

const features = featuresOf(manifestPath);
const notOptional = (reviewed.optionalFeatures ?? []).filter(
  (name) => features.get(name) !== false,
);
if (notOptional.length > 0) {
  console.error(
    `\nRecursos que deveriam estar com android:required="false":\n${list(notOptional)}`,
  );
  process.exit(1);
}
console.log(`Recursos opcionais conferidos:\n${list(reviewed.optionalFeatures ?? [])}`);
