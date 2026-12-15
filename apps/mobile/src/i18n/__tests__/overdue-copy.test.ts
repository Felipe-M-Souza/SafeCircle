import { strings } from "../pt-BR";

/**
 * Regressão RC: com o nome vazio (conta excluída, perfil incompleto) o aviso
 * de vencimento virava "O prazo de  venceu sem confirmação.".
 */
describe("copy de vencimento (pt-BR)", () => {
  const cases: Array<[string, (name: string) => string]> = [
    ["check-in", strings.checkins.memberOverdue],
    ["trajeto", strings.journeys.memberOverdue],
  ];

  it.each(cases)("%s: com nome, cita a pessoa", (_label, memberOverdue) => {
    expect(memberOverdue("Maria")).toContain("Maria");
    expect(memberOverdue("  Maria ")).toContain("de Maria ");
  });

  it.each(cases)(
    "%s: nome vazio ou só espaços não deixa texto quebrado",
    (_label, memberOverdue) => {
      for (const name of ["", "   "]) {
        const text = memberOverdue(name);
        expect(text).not.toMatch(/\s{2,}/);
        expect(text).not.toMatch(/ de (venceu|passou)/);
        expect(text).toMatch(/sem confirmação\.$/);
      }
    },
  );

  it("check-in: estado intermediário e ação do dono existem e não dizem 'seguro'", () => {
    expect(strings.checkins.deadlineReachedTitle).toBe("Prazo atingido");
    expect(strings.checkins.ownerOverdueAction).toBe("Confirme quando estiver em segurança.");
    expect(strings.checkins.remaining(0)).toBe(
      "Prazo encerrado. Aguardando confirmação do servidor...",
    );
    expect(strings.checkins.remaining(-30)).not.toMatch(/-\d/);
  });
});
