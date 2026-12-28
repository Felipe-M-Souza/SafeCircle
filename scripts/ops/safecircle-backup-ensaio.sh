#!/usr/bin/env bash
# SafeCircle: backup lógico da produção, restauração isolada, ensaio das
# migrations 0012 a 0017 e compatibilidade da API antiga e da candidata.
#
# Uso (Git Bash no Windows, WSL, macOS ou Linux):
#   bash safecircle-backup-ensaio.sh /caminho/do/repositorio/SafeCircle
#
# Garantias:
#   - Produção: só leitura (sessão com default_transaction_read_only=on) e só
#     depois de o próprio contêiner confirmar projeto, ambiente e serviço.
#   - Cópia: contêineres novos, sem rede externa (--network none), dados só em
#     memória. O script prova que a cópia é outro servidor antes de restaurar.
#   - Nenhum push ou e-mail: provedores `noop` e nenhuma saída para a internet.
#   - Nenhuma senha ou URL de conexão é pedida, usada ou impressa.
#   - O repositório local não é alterado (nem a árvore, nem o stash).
#
# Precisa de: Docker aberto, Railway CLI com login e chave SSH já registrada
# (rode `railway ssh` uma vez antes) e git.
set -Eeuo pipefail
umask 077
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' LC_ALL=C

SHA_ANTIGO=3abb8ff
SHA_CANDIDATO=e09203fde138122ffe7641a75c1c0e52402b0ec0
PROJETO=08a4e356-9c80-4852-9152-26f574e6fb64
AMBIENTE=production
SERVICO=Postgres
BANCO=railway
VERSAO_PG=18
IMAGEM="postgres:$VERSAO_PG"
ULTIMA_ESPERADA=1797388917452 # 0011_safe_places
PENDENTES_ESPERADAS="0012_discreet_sos 0013_sos_escalation 0014_activity_device_status 0015_multi_group_journeys 0016_user_profile_photos 0017_push_deliveries"
LIVRE_MINIMO_MB=1024

ID="safecircle-ensaio-$$"
PG="$ID-pg"
API="$ID-api"

falha() {
  echo "PAROU: $*" >&2
  [ -n "${REL:-}" ] && echo "PAROU: $*" >>"$REL"
  exit 1
}
trap 'falha "erro inesperado na linha $LINENO."' ERR
limpar() {
  trap - ERR
  docker rm -f "$API" "$PG" >/dev/null 2>&1 || true
  [ -n "${DUMP:-}" ] && rm -f "$DUMP.b64" || true
}
trap limpar EXIT

# ------------------------------------------------------------ preparação ---
REPO="${1:-}"
[ -n "$REPO" ] || falha "informe a pasta do repositório SafeCircle."
# Windows: com a conversão de caminhos desligada, o git.exe nativo precisa de C:/...
paraosnativo() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi; }
REPO="$(paraosnativo "$REPO")"
for c in railway docker git base64 sha256sum awk comm df; do
  command -v "$c" >/dev/null || falha "não encontrei o comando '$c'."
done
docker info >/dev/null 2>&1 || falha "o Docker não está rodando."
for s in "$SHA_ANTIGO" "$SHA_CANDIDATO"; do
  git -C "$REPO" cat-file -e "$s^{commit}" 2>/dev/null ||
    falha "o commit $s não está no repositório. Rode 'git fetch origin' nele."
done

BASE="${SAFECIRCLE_BACKUP_DIR:-$HOME/safecircle-backup-privado}"
case "$(echo "$BASE" | tr '[:upper:]' '[:lower:]')" in
  *onedrive* | *dropbox* | *"google drive"* | *googledrive* | *icloud* | *"meu drive"*)
    falha "a pasta de destino parece sincronizada com a nuvem. Defina SAFECIRCLE_BACKUP_DIR." ;;
esac
DESTINO="$BASE/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DESTINO"
if git -C "$(paraosnativo "$DESTINO")" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  falha "a pasta de destino está dentro de um repositório git."
fi
if command -v icacls >/dev/null 2>&1 && command -v cygpath >/dev/null 2>&1; then
  # Windows: tira a herança e deixa só o usuário atual com acesso.
  icacls "$(cygpath -w "$BASE")" /inheritance:r /grant:r "$USERNAME:(OI)(CI)F" >/dev/null ||
    falha "não consegui restringir o acesso à pasta de destino."
fi
LIVRE="$(df -Pm "$DESTINO" | awk 'NR==2{print $4}')"
[ "$LIVRE" -ge "$LIVRE_MINIMO_MB" ] || falha "só há $LIVRE MB livres no disco de destino."

# Windows: o railway ssh só procura id_ed25519/id_rsa; outra chave já
# registrada na conta pode ser indicada aqui (sem senha, ou carregada no agente).
CHAVE_SSH=()
if [ -n "${SAFECIRCLE_SSH_KEY:-}" ]; then
  [ -r "$SAFECIRCLE_SSH_KEY" ] || falha "não consigo ler a chave SSH indicada."
  CHAVE_SSH=(-i "$(cygpath -m "$SAFECIRCLE_SSH_KEY" 2>/dev/null || echo "$SAFECIRCLE_SSH_KEY")")
fi

DUMP="$DESTINO/safecircle-producao.dump"
REL="$DESTINO/relatorio.txt"
diz() { echo "$*" | tee -a "$REL"; }

# ------------------------------------------------------------ produção ------
# Executa na origem o script recebido em $1. A saída útil fica entre marcas,
# para avisos do Railway não virarem dados; a última marca traz o código.
remoto() {
  { echo 'echo "@@INICIO@@"'
    echo '('
    echo 'set -eo pipefail'
    echo "export PGOPTIONS='-c default_transaction_read_only=on -c lock_timeout=5000'"
    echo "$1"
    echo ')'
    echo 'echo "@@FIM:$?@@"'
  } | railway ssh "${CHAVE_SSH[@]}" -p "$PROJETO" -e "$AMBIENTE" -s "$SERVICO" -- bash -s 2>/dev/null |
    tr -d '\r' |
    awk '/^@@INICIO@@$/{dentro=1;next} /^@@FIM:[0-9]+@@$/{ok=($0=="@@FIM:0@@");dentro=0;next} dentro{print} END{exit ok?0:1}'
}
consulta_origem() {
  remoto "psql -X -A -t -v ON_ERROR_STOP=1 -U postgres -d $BANCO <<'FIMSQL'
$1;
FIMSQL"
}
copia() { # $1 = banco; o resto vai para o psql
  local banco="$1"; shift
  docker exec -i "$PG" psql -X -A -t -q -v ON_ERROR_STOP=1 -U postgres -d "$banco" "$@"
}

SQL_CONTAGEM="select relname||'='||(xpath('/row/c/text()', query_to_xml('select count(*) c from public.'||quote_ident(relname),false,true,'')))[1]::text from pg_class where relkind='r' and relnamespace='public'::regnamespace order by relname collate \"C\""
SQL_HISTORICO="select count(*)||' '||max(created_at) from drizzle.__drizzle_migrations"
SQL_SISTEMA="select system_identifier from pg_control_system()"
SQL_INTEGRIDADE="select 'fks='||(select count(*) from pg_constraint where contype='f' and connamespace='public'::regnamespace)||' outras_restricoes='||(select count(*) from pg_constraint where contype in ('p','u','c') and connamespace='public'::regnamespace)||' nao_validadas='||(select count(*) from pg_constraint where not convalidated and connamespace='public'::regnamespace)||' indices='||(select count(*) from pg_index i join pg_class c on c.oid=i.indrelid where c.relnamespace='public'::regnamespace)||' indices_invalidos='||(select count(*) from pg_index i join pg_class c on c.oid=i.indrelid where c.relnamespace='public'::regnamespace and not i.indisvalid)"

diz "== 1. Origem"
IDENT="$(remoto 'echo "$RAILWAY_PROJECT_ID $RAILWAY_ENVIRONMENT_NAME $RAILWAY_SERVICE_NAME"')" ||
  falha "não consegui abrir a sessão no Railway. Rode 'railway login' e 'railway ssh' uma vez e tente de novo."
[ "$IDENT" = "$PROJETO $AMBIENTE $SERVICO" ] || falha "a origem não é o Postgres de produção do SafeCircle."
diz "Confirmada pelo próprio contêiner: projeto SafeCircle, ambiente $AMBIENTE, serviço $SERVICO"
SO_LEITURA="$(consulta_origem 'show transaction_read_only')"
[ "$SO_LEITURA" = on ] || falha "a sessão na origem não está em somente leitura."
FERRAMENTA="$(remoto 'pg_dump --version')"
case "$FERRAMENTA" in *"(PostgreSQL) $VERSAO_PG."*) ;; *) falha "pg_dump inesperado: $FERRAMENTA" ;; esac
VERSAO_ORIGEM="$(consulta_origem 'show server_version')"
case "$VERSAO_ORIGEM" in "$VERSAO_PG".*) ;; *) falha "versão inesperada na origem: $VERSAO_ORIGEM" ;; esac
diz "PostgreSQL $VERSAO_ORIGEM; $FERRAMENTA; sessão somente leitura"
diz "Tamanho do banco: $(consulta_origem 'select pg_size_pretty(pg_database_size(current_database()))')"
SISTEMA_ORIGEM="$(consulta_origem "$SQL_SISTEMA")"
HISTORICO="$(consulta_origem "$SQL_HISTORICO")"
[ "$HISTORICO" = "12 $ULTIMA_ESPERADA" ] || falha "histórico de migrations inesperado na origem: $HISTORICO"
diz "Histórico na origem: 12 migrations, até a 0011"
ANTES="$(consulta_origem "$SQL_CONTAGEM")"
[ -n "$ANTES" ] || falha "não consegui ler as contagens da origem."

diz "== 2. Backup"
diz "Início: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
INICIO=$SECONDS
remoto "pg_dump -Fc -U postgres -d $BANCO | base64 -w 76" >"$DUMP.b64" ||
  falha "o pg_dump não terminou corretamente."
base64 -d "$DUMP.b64" >"$DUMP"
rm -f "$DUMP.b64"
[ "$(head -c 5 "$DUMP")" = PGDMP ] || falha "o arquivo gerado não é um dump em formato customizado."
[ "$ANTES" = "$(consulta_origem "$SQL_CONTAGEM")" ] ||
  falha "a produção mudou durante o backup, e as contagens não seriam comparáveis. Rode de novo."
SOMA="$(sha256sum "$DUMP" | cut -d' ' -f1)"
echo "$SOMA  safecircle-producao.dump" >"$DUMP.sha256"
chmod 400 "$DUMP" "$DUMP.sha256"
diz "Tamanho: $(wc -c <"$DUMP" | tr -d ' ') bytes; duração: $((SECONDS - INICIO)) s"
diz "SHA-256: $SOMA"

# ------------------------------------------------------------ cópia ---------
diz "== 3. Restauração isolada"
docker pull -q "$IMAGEM" >/dev/null
docker run -d --name "$PG" --network none --tmpfs /var/lib/postgresql \
  -e POSTGRES_HOST_AUTH_METHOD=trust "$IMAGEM" >/dev/null
for _ in $(seq 90); do
  # -h 127.0.0.1: o servidor temporário da inicialização só atende por socket.
  docker exec "$PG" pg_isready -q -h 127.0.0.1 -U postgres && break
  sleep 1
done
[ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$PG")" = none ] || falha "a cópia não está sem rede."
[ "$(copia postgres -c "$SQL_SISTEMA")" != "$SISTEMA_ORIGEM" ] ||
  falha "origem e destino são o mesmo servidor."
diz "Destino: contêiner local novo, sem rede, dados em memória, PostgreSQL $(copia postgres -c 'show server_version')"
diz "Identificador do servidor diferente do da produção: confirmado"
docker exec -i "$PG" pg_restore --list <"$DUMP" >"$DESTINO/conteudo.txt"
diz "Itens no índice do dump: $(grep -vc '^;' "$DESTINO/conteudo.txt")"
INICIO=$SECONDS
for banco in original individual migrado; do
  copia postgres -c "create database $banco"
  docker exec -i "$PG" pg_restore --no-owner --no-privileges --exit-on-error -U postgres -d "$banco" <"$DUMP"
done
diz "Restaurado em 3 bancos, sem erros, em $((SECONDS - INICIO)) s"
RESTAURADO="$(copia original -c "$SQL_CONTAGEM")"
[ "$RESTAURADO" = "$ANTES" ] || falha "as contagens da cópia não batem com a origem."
diz "Contagens iguais às da origem em todas as tabelas:"
diz "$RESTAURADO"
[ "$(copia original -c "$SQL_HISTORICO")" = "$HISTORICO" ] || falha "histórico de migrations diferente na cópia."
diz "Histórico de migrations igual ao da origem"
diz "Integridade: $(copia original -c "$SQL_INTEGRIDADE")"

# ------------------------------------------------------------ migrations ----
diz "== 4. Migrations, só na cópia"
PENDENTES="$(git -C "$REPO" show "$SHA_CANDIDATO:apps/api/drizzle/meta/_journal.json" | tr -d '\r' |
  awk -v u="$ULTIMA_ESPERADA" '/"when"/{gsub(/[^0-9]/,"");w=$0} /"tag"/{split($0,a,"\"");if(w+0>u+0)print a[4]}')"
[ "$(echo $PENDENTES)" = "$PENDENTES_ESPERADAS" ] || falha "migrations pendentes inesperadas: $(echo $PENDENTES)"

esquema() { docker exec "$PG" pg_dump --schema-only --no-owner -U postgres -d "$1" | sed '/^\\\(un\)\{0,1\}restrict /d'; }
# Impressão digital do conteúdo, usando as colunas que existiam antes.
SQL_IMPRESSAO="$(copia original -c "select string_agg(format('select %L||''=''||md5(coalesce(string_agg(h,'''' order by h),'''')) from (select md5(row(%s)::text) h from public.%I) t', table_name, cols, table_name), ' union all ' order by table_name) from (select c.table_name, string_agg(quote_ident(column_name), ',' order by ordinal_position) cols from information_schema.columns c join information_schema.tables t using (table_schema, table_name) where table_schema='public' and table_type='BASE TABLE' group by 1) x")"
impressao() { copia "$1" -c "$SQL_IMPRESSAO" | sort; }
esquema original >"$DESTINO/esquema-antes.sql"
DADOS_ANTES="$(impressao original)"

for m in $PENDENTES; do
  { echo 'begin;'; git -C "$REPO" show "$SHA_CANDIDATO:apps/api/drizzle/$m.sql"; echo; echo 'commit;'; } >"$DESTINO/migration.sql"
  T0="$(copia individual -c 'select (extract(epoch from clock_timestamp())*1000)::bigint')"
  copia individual <"$DESTINO/migration.sql" >"$DESTINO/migrations.log" 2>&1 ||
    { tail -n 5 "$DESTINO/migrations.log" >&2; falha "a migration $m falhou na cópia. A produção não foi tocada."; }
  T1="$(copia individual -c 'select (extract(epoch from clock_timestamp())*1000)::bigint')"
  diz "$m: aplicada, até $((T1 - T0)) ms (inclui abrir a sessão)"
done
rm -f "$DESTINO/migration.sql" "$DESTINO/migrations.log"

# ------------------------------------------------------------ imagens -------
diz "== 5. Imagens da API"
construir() { # $1 = commit, $2 = etiqueta
  # Final de linha LF, como no repositório, mesmo com autocrlf no Windows.
  git -C "$REPO" -c core.autocrlf=false -c core.eol=lf archive --format=tar "$1" |
    docker build -q -f apps/api/Dockerfile -t "$2" - >/dev/null
}
construir "$SHA_ANTIGO" safecircle-ensaio:antiga
construir "$SHA_CANDIDATO" safecircle-ensaio:candidata
diz "Antiga ($SHA_ANTIGO) e candidata (${SHA_CANDIDATO:0:7}) construídas pelo Dockerfile do projeto"

ambiente_api() { # $1 = banco; preenche AMB
  AMB=(-e NODE_ENV=development -e HOST=127.0.0.1 -e PORT=3000 -e RATE_LIMIT_PROFILE=relaxed
    -e SCHEDULER_POLL_INTERVAL_MS=1000 -e OUTBOX_POLL_INTERVAL_MS=100
    -e PUSH_PROVIDER=noop -e EMAIL_PROVIDER=noop
    -e "DATABASE_URL=postgres://postgres@127.0.0.1:5432/$1")
}
# O migrador real da candidata, na mesma transação única que o deploy usaria.
INICIO=$SECONDS
ambiente_api migrado
docker run --rm --network "container:$PG" "${AMB[@]}" safecircle-ensaio:candidata \
  node dist/scripts/migrate.js >/dev/null || falha "o migrador da candidata falhou na cópia."
diz "Migrador real da candidata: 0012 a 0017 em uma transação, $((SECONDS - INICIO)) s com a subida do contêiner"
[ "$(copia migrado -c 'select count(*) from drizzle.__drizzle_migrations')" = 18 ] || falha "histórico inesperado após migrar."

esquema individual >"$DESTINO/esquema-depois.sql"
[ "$(esquema migrado)" = "$(cat "$DESTINO/esquema-depois.sql")" ] ||
  falha "o esquema aplicado uma a uma difere do aplicado pelo migrador."
diz "Esquema igual nas duas formas de aplicar"
diz "Tabelas novas: $(comm -13 <(copia original -c "select tablename from pg_tables where schemaname='public'" | sort) <(copia migrado -c "select tablename from pg_tables where schemaname='public'" | sort) | tr '\n' ' ')"
SQL_COLUNAS="select table_name||'.'||column_name from information_schema.columns where table_schema='public' and table_name in (select unnest(string_to_array('$(echo "$RESTAURADO" | cut -d= -f1 | tr '\n' ',')',',')))"
diz "Colunas novas em tabelas existentes: $(comm -13 <(copia original -c "$SQL_COLUNAS" | sort) <(copia migrado -c "$SQL_COLUNAS" | sort) | tr '\n' ' ')"
REMOVIDAS="$(comm -23 <(copia original -c "$SQL_COLUNAS" | sort) <(copia migrado -c "$SQL_COLUNAS" | sort) | tr '\n' ' ')"
diz "Colunas removidas: ${REMOVIDAS:-nenhuma}"
MUDOU="$(comm -23 <(echo "$DADOS_ANTES") <(impressao migrado) | cut -d= -f1 | tr '\n' ' ')"
diz "Tabelas com dados anteriores alterados: ${MUDOU:-nenhuma}"
diz "Trajetos com grupo associado: $(copia migrado -c "select count(distinct journey_id)||' de '||(select count(*) from safe_journeys) from safe_journey_groups")"
diz "Integridade: $(copia migrado -c "$SQL_INTEGRIDADE")"

# ------------------------------------------------------------ compatibilidade
diz "== 6. Compatibilidade (contas sintéticas, sem rede, push e e-mail simulados)"
cat >"$DESTINO/fluxos.mjs" <<'JS'
import { randomUUID } from "node:crypto";
const [, , modo, versao] = process.argv;
const BASE = "http://127.0.0.1:3000";
const SENHA = "senha-sintetica-do-ensaio-1";
const PONTO = { latitude: -10.5, longitude: -30.25, accuracy: 12 };
async function http(method, path, { body, token, key, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  if (token) h.authorization = `Bearer ${token}`;
  if (key) h["idempotency-key"] = randomUUID();
  const r = await fetch(BASE + path, { method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const b = Buffer.from(await r.arrayBuffer());
  let j = null;
  try { j = JSON.parse(b.toString()); } catch { /* binário ou vazio */ }
  return { s: r.status, j, b };
}
const ok = (c, m) => { if (!c) throw new Error(m); };
const espera = (r, s, m) => { ok(r.s === s, `${m}: esperado ${s}, veio ${r.s} ${r.j?.code ?? ""}`); return r.j; };
const daqui = (min) => new Date(Date.now() + min * 60000).toISOString();
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
let falhas = 0;
async function etapa(nome, fn) {
  try { const x = await fn(); console.log(`  ${x === "n/a" ? "N/A  " : "OK   "} ${nome}`); }
  catch (e) { falhas++; console.log(`  FALHA ${nome}: ${e.message}`); }
}
async function pessoa(nome, email) {
  const j = espera(await http("POST", "/auth/register", { body: { name: nome, email, password: SENHA } }), 201, "cadastro");
  return { id: j.user.id, email, t: j.accessToken, r: j.refreshToken };
}
async function entrar(email) {
  const j = espera(await http("POST", "/auth/login", { body: { email, password: SENHA } }), 200, "login");
  return { id: j.user.id, email, t: j.accessToken, r: j.refreshToken };
}
async function grupoCom(a, b) {
  const g = espera(await http("POST", "/groups", { token: a.t, body: { name: "Ensaio" } }), 201, "grupo").id;
  const c = espera(await http("POST", `/groups/${g}/invitations`, { token: a.t, body: { email: b.email } }), 201, "convite").id;
  espera(await http("POST", `/me/group-invitations/${c}/accept`, { token: b.t }), 200, "aceite");
  return g;
}
const ponto = () => ({ clientUpdateId: randomUUID(), ...PONTO, capturedAt: new Date().toISOString() });

if (modo === "deixar") {
  // Rollback: a API antiga cria um trajeto sobre o banco já migrado.
  await etapa("Rollback: API antiga cria trajeto no banco migrado", async () => {
    const a = await pessoa("Volta A", "volta.a@safecircle.test");
    const b = await pessoa("Volta B", "volta.b@safecircle.test");
    const g = await grupoCom(a, b);
    espera(await http("POST", "/journeys", { token: a.t, key: 1, body: { groupId: g, destinationLabel: "Sintético", expectedArrivalAt: daqui(60), liveLocationEnabled: false } }), 201, "trajeto");
  });
} else if (modo === "conferir") {
  await etapa("Retorno: candidata mostra ao grupo o trajeto criado pela antiga", async () => {
    const b = await entrar("volta.b@safecircle.test");
    const g = espera(await http("GET", "/groups", { token: b.t }), 200, "grupos");
    const id = (Array.isArray(g) ? g : g.groups)[0].id;
    let n = 0;
    for (let i = 0; i < 30 && !n; i++) {
      const l = espera(await http("GET", `/groups/${id}/journeys`, { token: b.t }), 200, "trajetos");
      n = (Array.isArray(l) ? l : (l.journeys ?? l.items ?? [])).length;
      if (!n) await dormir(1000);
    }
    ok(n === 1, `o grupo vê ${n} trajeto(s)`);
  });
} else {
  let a, b, g, alerta;
  await etapa("Healthcheck e readiness", async () => {
    espera(await http("GET", "/health"), 200, "/health");
    espera(await http("GET", "/ready"), 200, "/ready");
  });
  await etapa("Autenticação: cadastro, login, renovação e logout", async () => {
    const s = randomUUID().slice(0, 8);
    a = await pessoa("Ensaio A", `ensaio.a.${s}@safecircle.test`);
    b = await pessoa("Ensaio B", `ensaio.b.${s}@safecircle.test`);
    const c = await entrar(a.email);
    const n = espera(await http("POST", "/auth/refresh", { body: { refreshToken: c.r } }), 200, "renovação");
    espera(await http("POST", "/auth/logout", { body: { refreshToken: n.refreshToken } }), 204, "logout");
    ok((await http("GET", "/me", { token: n.accessToken })).s === 401, "sessão encerrada ainda vale");
  });
  await etapa("Grupos: criação, convite, aceite e membros", async () => {
    g = await grupoCom(a, b);
    const m = espera(await http("GET", `/groups/${g}/members`, { token: b.t }), 200, "membros");
    ok((Array.isArray(m) ? m : m.members).length === 2, "esperava 2 membros");
  });
  await etapa("SOS: criação, leitura pelo grupo e confirmação", async () => {
    for (let i = 0; i < 2; i++) {
      const r = await http("POST", "/me/push-devices", { token: b.t, body: { token: `ExponentPushToken[${randomUUID().replace(/-/g, "")}]`, platform: "ANDROID", deviceId: randomUUID() } });
      ok(r.s === 200 || r.s === 201, `aparelho: ${r.s}`);
    }
    alerta = espera(await http("POST", "/alerts", { token: a.t, key: 1, body: { groupId: g, location: PONTO } }), 201, "SOS").id;
    ok(espera(await http("GET", `/alerts/${alerta}`, { token: b.t }), 200, "leitura").status === "ACTIVE", "SOS não está ativo");
    espera(await http("PUT", `/alerts/${alerta}/acknowledgement`, { token: b.t, body: { type: "GOING_TO_HELP" } }), 200, "confirmação");
  });
  await etapa("Localização ao vivo do SOS e encerramento", async () => {
    espera(await http("POST", `/alerts/${alerta}/live-location/start`, { token: a.t }), 201, "início");
    espera(await http("POST", `/alerts/${alerta}/live-location`, { token: a.t, body: ponto() }), 201, "ponto");
    const l = espera(await http("GET", `/alerts/${alerta}/live-location`, { token: b.t }), 200, "leitura");
    ok(l.latest?.latitude === PONTO.latitude, "posição não chegou ao grupo");
    ok(espera(await http("POST", `/alerts/${alerta}/resolve`, { token: a.t }), 200, "resolver").status === "RESOLVED", "não resolveu");
  });
  await etapa("Trajeto Seguro: criação, localização, grupo acompanha e chegada", async () => {
    const t = espera(await http("POST", "/journeys", { token: a.t, key: 1, body: { groupId: g, destinationLabel: "Sintético", expectedArrivalAt: daqui(30), liveLocationEnabled: true } }), 201, "criação").id;
    espera(await http("POST", `/journeys/${t}/live-location/start`, { token: a.t }), 201, "início");
    espera(await http("POST", `/journeys/${t}/live-location`, { token: a.t, body: ponto() }), 201, "ponto");
    espera(await http("GET", `/journeys/${t}`, { token: b.t }), 200, "leitura pelo grupo");
    ok(espera(await http("POST", `/journeys/${t}/arrive`, { token: a.t }), 200, "chegada").status === "ARRIVED", "não chegou");
  });
  await etapa("Check-in: criação e confirmação", async () => {
    const c = espera(await http("POST", "/checkins", { token: a.t, key: 1, body: { groupId: g, dueAt: daqui(30) } }), 201, "criação").id;
    espera(await http("GET", `/checkins/${c}`, { token: b.t }), 200, "leitura pelo grupo");
    ok(espera(await http("POST", `/checkins/${c}/safe`, { token: a.t }), 200, "confirmação").status === "SAFE", "não confirmou");
  });
  await etapa("Foto de perfil: envio, leitura pelo grupo e remoção", async () => {
    if (versao === "antiga") { ok((await http("GET", "/me/profile-photo/capabilities", { token: a.t })).s === 404, "rota inesperada"); return "n/a"; }
    const { default: sharp } = await import("sharp");
    const raw = await sharp({ create: { width: 300, height: 300, channels: 3, background: "#336699" } }).jpeg().toBuffer();
    const e = await http("PUT", "/me/profile-photo", { token: a.t, raw, headers: { "content-type": "image/jpeg", "if-none-match": "*" } });
    const v = espera(e, 200, "envio").profilePhoto.version;
    const f = await http("GET", `/users/${a.id}/profile-photo`, { token: b.t });
    ok(f.s === 200 && f.b.length > 100, `leitura: ${f.s}`);
    const d = await http("DELETE", "/me/profile-photo", { token: a.t, headers: { "if-match": `"${v}"` } });
    ok(d.s === 200 || d.s === 204, `remoção: ${d.s}`);
  });
}
process.exit(falhas ? 1 : 0);
JS

FALHAS=0
subir() { # $1 = antiga|candidata, $2 = banco
  docker rm -f "$API" >/dev/null 2>&1 || true
  ambiente_api "$2"
  if [ "$1" = candidata ]; then AMB+=(-e PROFILE_PHOTOS_ENABLED=true); fi
  # Só o servidor: o comando padrão da imagem também aplicaria migrations.
  docker run -d --name "$API" --network "container:$PG" "${AMB[@]}" \
    "safecircle-ensaio:$1" node dist/server.js >/dev/null
  for _ in $(seq 60); do
    docker exec "$API" wget -qO- http://127.0.0.1:3000/ready >/dev/null 2>&1 && return 0
    sleep 1
  done
  docker logs --tail 5 "$API" >&2
  falha "a API $1 não ficou pronta sobre o banco $2."
}
fluxos() { # $1 = modo, $2 = versão
  # Módulo dentro da pasta da API, para achar as dependências dela (sharp).
  docker exec -i -u root "$API" sh -c 'cat > /app/apps/api/fluxos.mjs' <"$DESTINO/fluxos.mjs"
  docker exec "$API" node fluxos.mjs "$1" "$2" 2>&1 | tee -a "$REL" || FALHAS=$((FALHAS + 1))
}
SQL_OUTBOX="select 'pendentes='||count(*) filter (where status in ('PENDING','PROCESSING'))||' descartados='||count(*) filter (where status='DEAD')||' push_processados='||count(*) filter (where status='PROCESSED' and event_type like 'PUSH%') from outbox_events"
outbox() { # $1 = banco
  for _ in $(seq 30); do
    [ "$(copia "$1" -c "select count(*) from outbox_events where status in ('PENDING','PROCESSING')")" = 0 ] && break
    sleep 1
  done
  diz "  Outbox: $(copia "$1" -c "$SQL_OUTBOX")"
}
historico_intacto() { # $1 = banco, $2 = total
  [ "$(copia "$1" -c 'select count(*) from drizzle.__drizzle_migrations')" = "$2" ] ||
    falha "o teste de compatibilidade alterou o histórico de migrations."
}

diz "Outbox restaurada: $(copia original -c "$SQL_OUTBOX")"
diz "A. API antiga sobre o esquema original"
subir antiga original; fluxos completo antiga; outbox original; historico_intacto original 12
diz "B. API antiga sobre o esquema migrado (rollback da aplicação)"
subir antiga migrado; fluxos completo antiga; fluxos deixar antiga; outbox migrado; historico_intacto migrado 18
diz "C. API candidata sobre o esquema migrado, depois do rollback"
subir candidata migrado; fluxos conferir candidata; fluxos completo candidata; outbox migrado; historico_intacto migrado 18
diz "  Recibos de push gravados: $(copia migrado -c 'select count(*) from push_deliveries')"
diz "Integridade final: $(copia migrado -c "$SQL_INTEGRIDADE")"
rm -f "$DESTINO/fluxos.mjs"

diz "== 7. Encerramento"
(cd "$DESTINO" && sha256sum -c safecircle-producao.dump.sha256 >/dev/null) || falha "o dump original mudou durante o ensaio."
diz "Dump original intacto (SHA-256 conferido de novo)"
[ "$FALHAS" = 0 ] || falha "houve falhas de compatibilidade; veja acima."
diz "RESULTADO: APROVADO"
echo
echo "Backup: $DUMP"
echo "Ele tem dados pessoais: não envie a ninguém nem cole em conversas."
echo "Pode compartilhar somente: $REL"
