import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type KeyboardEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";

/**
 * Área rolável que nunca deixa o campo focado atrás do teclado.
 *
 * Por que existe (causa raiz): no Expo SDK 57 o Android roda sempre em
 * edge-to-edge. Nesse modo o `adjustResize` do manifesto deixa de encolher a
 * janela quando o teclado abre, e o app passa a ser responsável por reservar o
 * espaço do teclado. As telas de autenticação usavam `KeyboardAvoidingView`
 * só no iOS (`behavior` indefinido no Android), então no Android nada reservava
 * esse espaço e os campos de baixo (Senha, Confirmar senha) ficavam cobertos.
 *
 * Como resolve, sem números fixos por aparelho:
 * 1. Mede onde esta área termina na janela e onde o teclado começa
 *    (`endCoordinates.screenY`, informado pelo sistema) e reserva só a parte
 *    sobreposta como espaço inferior. Se o sistema já tiver encolhido a janela
 *    (Android sem edge-to-edge), a sobreposição é zero e nada muda.
 * 2. Rola até o campo focado (rótulo, campo e mensagem de erro) ficar
 *    inteiro visível, com uma folga.
 * 3. Quando o teclado fecha, o espaço reservado volta a zero: nada de área
 *    vazia sobrando.
 *
 * É opcional (só as telas que a usam mudam): nenhuma configuração global de
 * teclado do app é alterada.
 */

/** Folga entre o campo revelado e a borda visível (acima do teclado). */
export const REVEAL_MARGIN = 24;

export interface WindowBox {
  top: number;
  bottom: number;
}

/** Quanto desta área fica atrás do teclado (0 se o teclado não a cobre). */
export function keyboardOverlap(containerBottom: number, keyboardTop: number): number {
  return Math.max(0, Math.round(containerBottom - keyboardTop));
}

/**
 * Quanto rolar (positivo = para baixo) para o campo ficar inteiro dentro da
 * parte visível. Se o campo for maior que a área visível, prioriza o topo
 * (rótulo e começo do que está sendo digitado).
 */
export function scrollDeltaToReveal(
  field: WindowBox,
  viewport: WindowBox,
  margin = REVEAL_MARGIN,
): number {
  const visibleTop = viewport.top + margin;
  const visibleBottom = viewport.bottom - margin;
  if (field.top < visibleTop) return field.top - visibleTop;
  if (field.bottom > visibleBottom) {
    return Math.min(field.bottom - visibleBottom, field.top - visibleTop);
  }
  return 0;
}

/** O que um campo precisa para pedir para ser revelado. */
export interface Measurable {
  measureInWindow?: (cb: (x: number, y: number, width: number, height: number) => void) => void;
}

type Measure = (target: Measurable | null) => Promise<WindowBox | null>;

const defaultMeasure: Measure = (target) =>
  new Promise((resolve) => {
    if (!target || typeof target.measureInWindow !== "function") {
      resolve(null);
      return;
    }
    target.measureInWindow((_x, y, _w, height) => resolve({ top: y, bottom: y + height }));
  });

let measure: Measure = defaultMeasure;

/** Só para testes: o renderizador de testes não tem layout real. */
export function setMeasureForTests(fn: Measure | null): void {
  measure = fn ?? defaultMeasure;
}

interface KeyboardAwareContextValue {
  /** Um campo recebeu foco: guarda-o e o revela. */
  focused: (target: Measurable | null) => void;
  /** Um campo perdeu foco. */
  blurred: (target: Measurable | null) => void;
}

const KeyboardAwareContext = createContext<KeyboardAwareContextValue | null>(null);

/** Usado pelo `TextField`. Fora de uma `KeyboardAwareScrollView`, é null. */
export function useKeyboardAware(): KeyboardAwareContextValue | null {
  return useContext(KeyboardAwareContext);
}

interface KeyboardAwareScrollViewProps extends ScrollViewProps {
  /** Estilo da área externa (a que encolhe quando o teclado abre). */
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** iOS avisa antes de animar; Android só avisa depois que o teclado abriu. */
function keyboardEvents() {
  return Platform.OS === "ios"
    ? ({ show: "keyboardWillShow", hide: "keyboardWillHide" } as const)
    : ({ show: "keyboardDidShow", hide: "keyboardDidHide" } as const);
}

export function KeyboardAwareScrollView({
  style,
  testID = "keyboard-aware",
  children,
  onScroll,
  onContentSizeChange,
  scrollEventThrottle,
  keyboardShouldPersistTaps = "handled",
  ...scrollProps
}: KeyboardAwareScrollViewProps): React.JSX.Element {
  const containerRef = useRef<View>(null);
  const scrollRef = useRef<ScrollView>(null);
  const offsetRef = useRef(0);
  const focusedRef = useRef<Measurable | null>(null);
  const keyboardTopRef = useRef<number | null>(null);
  const insetRef = useRef(0);
  const frameRef = useRef<number | null>(null);
  const [inset, setInset] = useState(0);

  /** Rola até o campo focado ficar inteiro acima do teclado. */
  const revealOnce = useCallback(async () => {
    const field = focusedRef.current;
    if (!field) return;
    const startOffset = offsetRef.current;
    const [box, container] = await Promise.all([
      measure(field),
      measure(containerRef.current as unknown as Measurable),
    ]);
    if (!box || !container || focusedRef.current !== field) return;
    // A rolagem mudou enquanto medíamos: a medida está velha, não corrige.
    if (offsetRef.current !== startOffset) return;
    const viewport = { top: container.top, bottom: container.bottom - insetRef.current };
    const delta = scrollDeltaToReveal(box, viewport);
    if (delta === 0) return;
    const y = Math.max(0, offsetRef.current + delta);
    // Salto direto (como o ajuste nativo do Android): a próxima medida já
    // reflete a nova posição, então revelar de novo não rola a mais.
    offsetRef.current = y;
    scrollRef.current?.scrollTo({ y, animated: false });
  }, []);

  // Um pedido por vez (Codex P2): layout, conteúdo e teclado podem pedir ao
  // mesmo tempo; pedidos que chegam durante uma medida viram UMA nova rodada,
  // feita depois, com medidas da posição já corrigida. Assim a mesma
  // correção nunca é aplicada duas vezes.
  const revealingRef = useRef(false);
  const revealAgainRef = useRef(false);
  const reveal = useCallback(async () => {
    if (revealingRef.current) {
      revealAgainRef.current = true;
      return;
    }
    revealingRef.current = true;
    try {
      do {
        revealAgainRef.current = false;
        await revealOnce();
      } while (revealAgainRef.current);
    } finally {
      revealingRef.current = false;
    }
  }, [revealOnce]);

  const applyKeyboard = useCallback(
    async (keyboardTop: number | null) => {
      keyboardTopRef.current = keyboardTop;
      let next = 0;
      if (keyboardTop !== null) {
        const container = await measure(containerRef.current as unknown as Measurable);
        // O teclado já fechou enquanto medíamos: não reserva nada.
        if (keyboardTopRef.current !== keyboardTop) return;
        // A borda externa não muda com o espaço reservado (ele é interno).
        if (container) next = keyboardOverlap(container.bottom, keyboardTop);
      }
      insetRef.current = next;
      setInset(next);
      // Depois que o espaço é reservado, a rolagem alcança o campo.
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current =
        keyboardTop === null
          ? null
          : requestAnimationFrame(() => {
              frameRef.current = null;
              void reveal();
            });
    },
    [reveal],
  );

  useEffect(() => {
    const events = keyboardEvents();
    const show = Keyboard.addListener(events.show, (event: KeyboardEvent) => {
      void applyKeyboard(event.endCoordinates.screenY);
    });
    const hide = Keyboard.addListener(events.hide, () => {
      void applyKeyboard(null);
    });
    return () => {
      show.remove();
      hide.remove();
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [applyKeyboard]);

  const context = useMemo<KeyboardAwareContextValue>(
    () => ({
      focused: (target) => {
        focusedRef.current = target;
        // Com o teclado já aberto (ex.: "Próximo"), revela agora; senão o
        // evento de abertura do teclado revela depois de reservar o espaço.
        if (keyboardTopRef.current !== null) void reveal();
      },
      blurred: (target) => {
        if (focusedRef.current === target) focusedRef.current = null;
      },
    }),
    [reveal],
  );

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offsetRef.current = event.nativeEvent.contentOffset.y;
      onScroll?.(event);
    },
    [onScroll],
  );

  // O conteúdo cresceu (ex.: apareceu "As senhas…" ou um erro abaixo do campo
  // focado): revela de novo para nada novo ficar atrás do teclado (Codex P2).
  const handleContentSizeChange = useCallback(
    (width: number, height: number) => {
      if (keyboardTopRef.current !== null) void reveal();
      onContentSizeChange?.(width, height);
    },
    [reveal, onContentSizeChange],
  );

  const handleLayout = useCallback(
    (_event: LayoutChangeEvent) => {
      if (keyboardTopRef.current !== null) void reveal();
    },
    [reveal],
  );

  return (
    <KeyboardAwareContext.Provider value={context}>
      <View
        ref={containerRef}
        style={[styles.flex, style, { paddingBottom: inset }]}
        testID={testID}
      >
        <ScrollView
          ref={scrollRef}
          {...scrollProps}
          keyboardShouldPersistTaps={keyboardShouldPersistTaps}
          onScroll={handleScroll}
          scrollEventThrottle={scrollEventThrottle ?? 16}
          onLayout={handleLayout}
          onContentSizeChange={handleContentSizeChange}
          testID={`${testID}-scroll`}
        >
          {children}
        </ScrollView>
      </View>
    </KeyboardAwareContext.Provider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
