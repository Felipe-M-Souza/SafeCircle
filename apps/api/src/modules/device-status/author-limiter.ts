/**
 * Limite de escritas de status do aparelho por AUTOR (ADR 0020), somando
 * todas as atividades dele. Complementa o intervalo mínimo por
 * compartilhamento, que vive no banco.
 *
 * Em memória e por instância, como os demais limites (ADR 0012). Só se aplica
 * às rotas de status do aparelho: SOS, confirmação e encerramento nunca passam
 * por aqui.
 */
export class AuthorWriteLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxPerWindow: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Registra uma escrita; `false` quando o autor passou do teto na janela. */
  tryConsume(userId: string): boolean {
    const now = this.now();
    const recent = (this.hits.get(userId) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.maxPerWindow) {
      this.hits.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(userId, recent);
    if (this.hits.size > 10_000) this.prune(now);
    return true;
  }

  private prune(now: number): void {
    for (const [userId, list] of this.hits) {
      if (list.every((at) => now - at >= this.windowMs)) this.hits.delete(userId);
    }
  }
}
