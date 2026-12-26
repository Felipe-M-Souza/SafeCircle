import {
  AVATAR_PALETTE,
  AVATAR_TEXT_COLOR,
  avatarColorFor,
  contrastRatio,
  initialsOf,
} from "../initials";
import { base64ToBytes, parseEtag } from "../photo-transport";

describe("iniciais do avatar (ADR 0022)", () => {
  it.each([
    ["Ana Maria Souza", "AS"],
    ["ana", "A"],
    ["  joão   pedro ", "JP"],
    ["Élida Ômega", "ÉÔ"],
    ["", "?"],
    ["!!!", "?"],
  ])("%s → %s", (name, expected) => {
    expect(initialsOf(name)).toBe(expected);
  });

  it("toda cor da paleta tem contraste AA (≥ 4,5:1) com o texto branco", () => {
    for (const color of AVATAR_PALETTE) {
      expect(contrastRatio(color, AVATAR_TEXT_COLOR)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("cor estável por pessoa", () => {
    expect(avatarColorFor("user-1")).toBe(avatarColorFor("user-1"));
    expect(AVATAR_PALETTE).toContain(avatarColorFor("qualquer"));
  });
});

describe("transporte binário", () => {
  it("decodifica Base64 sem atob", () => {
    expect(Array.from(base64ToBytes("/9j/4A=="))).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(Array.from(base64ToBytes("AAEC"))).toEqual([0, 1, 2]);
  });

  it("só aceita ETag forte no formato emitido pelo servidor", () => {
    expect(parseEtag('"abcdefghijklmnopqrstuv"')).toBe("abcdefghijklmnopqrstuv");
    expect(parseEtag('W/"abcdefghijklmnopqrstuv"')).toBeNull();
    expect(parseEtag('"curto"')).toBeNull();
    expect(parseEtag(null)).toBeNull();
  });
});
