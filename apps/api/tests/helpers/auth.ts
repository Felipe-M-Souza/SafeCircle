import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { loadEnv } from "../../src/config/env.js";
import { JWT_ALGORITHM, JWT_AUDIENCE, JWT_ISSUER } from "../../src/plugins/auth.js";

export interface TestUser {
  userId: string;
  email: string;
  name: string;
  accessToken: string;
  /** Refresh token da sessão criada no registro (Phase 11: testes de sessão). */
  refreshToken: string;
  password: string;
}

let counter = 0;

/**
 * Registra um usuário novo e retorna seus dados + access token.
 */
export async function registerUser(
  app: FastifyInstance,
  overrides: Partial<{ name: string; email: string; password: string }> = {},
): Promise<TestUser> {
  counter += 1;
  const name = overrides.name ?? `Usuário ${counter}`;
  const email = overrides.email ?? `user${counter}@example.com`;
  const password = overrides.password ?? "senhaSegura123";

  const res = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: { name, email, password },
  });
  if (res.statusCode !== 201) {
    throw new Error(`Falha ao registrar usuário de teste: ${res.statusCode} ${res.payload}`);
  }
  const body = res.json();
  return {
    userId: body.user.id,
    email: body.user.email,
    name,
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    password,
  };
}

export function authHeaders(user: TestUser): Record<string, string> {
  return { authorization: `Bearer ${user.accessToken}` };
}

/** Claims do access token (sem verificar assinatura — uso exclusivo em testes). */
export function decodeAccessToken(accessToken: string): Record<string, unknown> {
  const payload = accessToken.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

/** Id da sessão (`sid`) embutido no access token do usuário de teste. */
export function sessionIdOf(user: TestUser): string {
  return decodeAccessToken(user.accessToken).sid as string;
}

/**
 * Assina um access token de teste com o emissor e a audiência da API.
 * Desde o `@fastify/jwt` 10.2.x as opções por chamada são MESCLADAS aos padrões
 * (antes os substituíam); o helper continua explícito para não depender disso.
 */
export function signTestAccessToken(
  app: FastifyInstance,
  claims: { sub: string; sid: string },
  options: { expiresIn?: string; iss?: string; aud?: string } = {},
): string {
  return app.jwt.sign(claims, {
    expiresIn: options.expiresIn ?? "15m",
    iss: options.iss ?? JWT_ISSUER,
    aud: options.aud ?? JWT_AUDIENCE,
  });
}

/**
 * Monta um JWT HS256 com EXATAMENTE as claims dadas, com o segredo de teste,
 * sem passar pelo `app.jwt.sign` (que mescla `iss`/`aud`/`exp`/`iat` padrão).
 * Serve para provar que a VERIFICAÇÃO recusa tokens bem assinados mas com
 * claims ausentes ou erradas.
 */
export function signRawTestToken(claims: Record<string, unknown>): string {
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head = b64({ alg: JWT_ALGORITHM, typ: "JWT" });
  const body = b64(claims);
  const signature = createHmac("sha256", loadEnv(process.env).jwtAccessSecret)
    .update(`${head}.${body}`)
    .digest("base64url");
  return `${head}.${body}.${signature}`;
}
