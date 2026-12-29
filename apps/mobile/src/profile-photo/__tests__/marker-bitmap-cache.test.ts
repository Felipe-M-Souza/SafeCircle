import { MARKER_CACHE_LIMIT, MarkerBitmapCache, photoFingerprint } from "../marker-bitmap-cache";
import type { AvatarMarkerOptions } from "../../../modules/avatar-marker";

// URIs SINTÉTICOS.
const PHOTO_A = "data:image/jpeg;base64,/9j/AAAA";
const PHOTO_B = "data:image/jpeg;base64,/9j/BBBB";

const options = (photo: string | null, borderColor = "#F87171"): AvatarMarkerOptions => ({
  photo,
  initials: "BL",
  sizeDp: 44,
  borderDp: 3,
  paddingDp: 2,
  borderColor,
  fillColor: "#1D4ED8",
  textColor: "#FFFFFF",
});

function setup() {
  let n = 0;
  const pending: Array<() => void> = [];
  const deps = {
    render: jest.fn(
      (o: AvatarMarkerOptions) =>
        new Promise<string>((resolve) => {
          n += 1;
          const uri = `data:image/png;base64,png${n}-${o.photo ? "foto" : "ini"}`;
          pending.push(() => resolve(uri));
        }),
    ),
    evict: jest.fn(async () => undefined),
    density: jest.fn(() => 3),
  };
  const flush = async () => {
    while (pending.length) pending.shift()!();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { cache: new MarkerBitmapCache(deps), deps, flush };
}

describe("MarkerBitmapCache (marcador do mapa em bitmap)", () => {
  it("mesmo pedido: desenha UMA vez e reaproveita (pontos de GPS não redesenham)", async () => {
    const { cache, deps, flush } = setup();
    const a = cache.get("bia", options(PHOTO_A));
    const b = cache.get("bia", options(PHOTO_A));
    await flush();
    await expect(a).resolves.toBe(await b);
    for (let i = 0; i < 5; i += 1) await cache.get("bia", options(PHOTO_A));
    expect(deps.render).toHaveBeenCalledTimes(1);
  });

  it("borda diferente (desatualizado) é outro desenho; a foto continua a mesma", async () => {
    const { cache, deps, flush } = setup();
    void cache.get("bia", options(PHOTO_A));
    void cache.get("bia", options(PHOTO_A, "#94A3B8"));
    await flush();
    expect(deps.render).toHaveBeenCalledTimes(2);
    expect(cache.size()).toBe(2);
  });

  it("densidade entra na chave (tela diferente → bitmap no tamanho certo)", async () => {
    const { cache, deps, flush } = setup();
    void cache.get("bia", options(PHOTO_A));
    deps.density.mockReturnValue(2);
    void cache.get("bia", options(PHOTO_A));
    await flush();
    expect(deps.render).toHaveBeenCalledTimes(2);
  });

  it("foto trocada/removida: PNGs da foto antiga saem do cache e do Fresco", async () => {
    const { cache, deps, flush } = setup();
    const old = cache.get("bia", options(PHOTO_A));
    void cache.get("ana", options(PHOTO_A));
    await flush();
    const oldUri = await old;
    cache.retainPhoto("bia", null);
    expect(deps.evict).toHaveBeenCalledWith([oldUri]);
    // A outra pessoa não é afetada.
    expect(cache.size()).toBe(1);
    // Mantém quando a foto continua a mesma.
    deps.evict.mockClear();
    cache.retainPhoto("ana", PHOTO_A);
    expect(deps.evict).not.toHaveBeenCalled();
  });

  it("desenho que chega depois da troca de foto é descartado (nunca mostra a antiga)", async () => {
    const { cache, deps, flush } = setup();
    const late = cache.get("bia", options(PHOTO_A));
    cache.retainPhoto("bia", PHOTO_B);
    await flush();
    await expect(late).rejects.toThrow("descartado");
    expect(deps.evict).toHaveBeenCalledWith([expect.stringContaining("png1")]);
    expect(cache.size()).toBe(0);
  });

  it("logout: tudo sai e desenhos atrasados da conta anterior são descartados", async () => {
    const { cache, deps, flush } = setup();
    const done = cache.get("bia", options(PHOTO_A));
    await flush();
    const doneUri = await done;
    const late = cache.get("ana", options(PHOTO_B));
    cache.clear();
    expect(deps.evict).toHaveBeenCalledWith([doneUri]);
    await flush();
    await expect(late).rejects.toThrow("descartado");
    expect(cache.size()).toBe(0);
  });

  it("falha do desenho nativo: rejeita e permite tentar de novo depois", async () => {
    const { cache, deps } = setup();
    deps.render.mockRejectedValueOnce(new Error("nativo"));
    await expect(cache.get("bia", options(null))).rejects.toThrow("nativo");
    expect(cache.size()).toBe(0);
  });

  it(`limite de ${MARKER_CACHE_LIMIT} entradas: a menos usada sai (e do Fresco)`, async () => {
    const { cache, deps, flush } = setup();
    for (let i = 0; i <= MARKER_CACHE_LIMIT; i += 1) void cache.get(`p${i}`, options(PHOTO_A));
    await flush();
    expect(cache.size()).toBe(MARKER_CACHE_LIMIT);
    for (let i = 0; i < 3; i += 1) void cache.get(`q${i}`, options(PHOTO_A));
    await flush();
    expect(cache.size()).toBe(MARKER_CACHE_LIMIT);
    expect(deps.evict).toHaveBeenCalled();
  });

  it("impressão digital: fotos diferentes → chaves diferentes; sem foto → 'none'", () => {
    expect(photoFingerprint(null)).toBe("none");
    expect(photoFingerprint(PHOTO_A)).not.toBe(photoFingerprint(PHOTO_B));
    expect(photoFingerprint(PHOTO_A)).toBe(photoFingerprint(`${PHOTO_A}`));
  });
});
