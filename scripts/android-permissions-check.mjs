#!/usr/bin/env node
/**
 * Confere as permissões do manifest Android FINAL (mesclado pelo Gradle).
 *
 * O `app.json` não basta: bibliotecas e o modelo da Expo acrescentam permissões
 * que só aparecem depois da mesclagem. Uma permissão nova precisa passar por
 * revisão (e pela declaração da Play Console) antes de chegar à loja.
 *
 * Uso: node scripts/android-permissions-check.mjs <manifest> [<manifest-base>]
 */
import { readFileSync } from "node:fs";

const [manifestPath, basePath] = process.argv.slice(2);
if (!manifestPath) {
  console.error("Uso: android-permissions-check.mjs <manifest> [<manifest-base>]");
  process.exit(2);
}

function permissionsOf(path) {
  const xml = readFileSync(path, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const names = [...xml.matchAll(/<uses-permission(?:-sdk-23)?\b[^>]*?android:name="([^"]+)"/g)];
  return [...new Set(names.map((match) => match[1]))].sort();
}

const diff = (a, b) => a.filter((item) => !b.includes(item));
const list = (items) => (items.length ? items.map((item) => `  ${item}`).join("\n") : "  (nenhuma)");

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

const expectedFile = new URL("../apps/mobile/android-permissions.json", import.meta.url);
const expected = JSON.parse(readFileSync(expectedFile, "utf8")).release;
const added = diff(actual, expected);
const missing = diff(expected, actual);
if (added.length > 0 || missing.length > 0) {
  console.error("\nDiverge de apps/mobile/android-permissions.json.");
  console.error(`Sem revisão:\n${list(added)}\nEsperadas e ausentes:\n${list(missing)}`);
  process.exit(1);
}
console.log("\nIgual à lista revisada.");
