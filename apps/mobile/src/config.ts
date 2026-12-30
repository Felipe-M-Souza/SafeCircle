/**
 * Configuração pública do app mobile.
 * EXPO_PUBLIC_* é embutido no bundle e considerado público — nunca conter segredos.
 */
export const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000";

/** Página pública da política de privacidade (site do SafeCircle). */
export const PRIVACY_POLICY_URL = "https://safecircle.softechconsulting.com.br/privacidade";
/** Página pública dos termos de uso (site do SafeCircle). */
export const TERMS_URL = "https://safecircle.softechconsulting.com.br/termos";
/** Canal de privacidade indicado na política (pedidos de cópia dos dados). */
export const PRIVACY_CONTACT_EMAIL = "privacidade@softechconsulting.com.br";
