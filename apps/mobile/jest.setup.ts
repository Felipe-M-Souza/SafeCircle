/**
 * Setup global dos testes mobile (Jest + jest-expo).
 *
 * Módulos nativos do Expo são substituídos por mocks: os testes nunca usam
 * GPS real, armazenamento seguro real nem push real (regras 02/06).
 */
import { setMapDiagnosticsSink } from "./src/lib/map-diagnostics";

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3, High: 4 },
  PermissionStatus: { GRANTED: "granted", DENIED: "denied", UNDETERMINED: "undetermined" },
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  getCurrentPositionAsync: jest.fn(async () => {
    throw new Error("GPS indisponível no ambiente de testes.");
  }),
  // Phase 6 — localização ao vivo (foreground): sem GPS real nos testes.
  hasServicesEnabledAsync: jest.fn(async () => true),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  // Phase 13 — atualizações do SO (serviço em primeiro plano no Android).
  startLocationUpdatesAsync: jest.fn(async () => undefined),
  stopLocationUpdatesAsync: jest.fn(async () => undefined),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
}));

// ADR 0020 — bateria: nenhum teste lê a bateria real do computador.
jest.mock("expo-battery", () => ({
  BatteryState: { UNKNOWN: 0, UNPLUGGED: 1, CHARGING: 2, FULL: 3, NOT_CHARGING: 4 },
  getBatteryLevelAsync: jest.fn(async () => 0.78),
  getBatteryStateAsync: jest.fn(async () => 1),
  addBatteryStateListener: jest.fn(() => ({ remove: jest.fn() })),
}));

// Phase 13 — TaskManager: a task é registrada em memória, nunca no SO.
jest.mock("expo-task-manager", () => {
  const tasks = new Map<string, unknown>();
  return {
    __esModule: true,
    defineTask: jest.fn((name: string, handler: unknown) => tasks.set(name, handler)),
    isTaskDefined: jest.fn((name: string) => tasks.has(name)),
    unregisterTaskAsync: jest.fn(async () => undefined),
    /** Só para os testes: dispara a task registrada. */
    __getTask: (name: string) => tasks.get(name),
  };
});

// Phase 6 — mapa: componente nativo substituído por Views simples.
// Bugfix RC (2026-12-15): o mock imita o ciclo de vida real do react-native-maps:
// - `onMapReady` chega de forma assíncrona depois da montagem (getMapAsync);
// - os filhos (Marker, Circle, Polyline) só são renderizados depois de pronto,
//   como em `MapView.tsx` (`childrenNodes = isReady ? children : null`);
// - comando de câmera antes de pronto é DESCARTADO, como no Android
//   (`MapView.java`: `if (map == null) return;`).
// - `onMapLoaded` (tiles desenhados) chega DEPOIS de `onMapReady` e pode não
//   chegar nunca (mapa "pronto mas em branco" observado no aparelho).
// Os testes inspecionam `__maps` (instâncias montadas) e podem desligar a
// prontidão/carga automáticas com `__setAutoReady(false)` / `__setAutoLoaded(false)`
// para controlar o momento (`fireMapReady()` / `fireMapLoaded()`).
// Diagnóstico do mapa (`[SafeCircle:map]`) silenciado nos testes; quem quiser
// inspecionar instala o próprio sink com `setMapDiagnosticsSink`.
beforeEach(() => {
  setMapDiagnosticsSink(() => undefined);
});

jest.mock("react-native-maps", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  interface MockProps {
    children?: React.ReactNode;
    testID?: string;
    onMapReady?: () => void;
    onMapLoaded?: () => void;
    onPanDrag?: () => void;
    onPress?: (event: unknown) => void;
    initialRegion?: unknown;
  }
  interface MockCameraCall {
    region: unknown;
    duration: number | undefined;
    applied: boolean;
  }
  interface MockMapInstance {
    ready: boolean;
    loaded: boolean;
    mounted: boolean;
    initialRegion: unknown;
    cameraCalls: MockCameraCall[];
    /** Câmera efetivamente aplicada (última chamada feita com o mapa pronto). */
    camera: unknown;
    fireMapReady: () => void;
    fireMapLoaded: () => void;
  }
  const maps: MockMapInstance[] = [];
  let autoReady = true;
  let autoLoaded = true;

  const MapView = React.forwardRef<unknown, MockProps>(function MockMapView(props, ref) {
    const [ready, setReady] = React.useState(false);
    const onMapReadyRef = React.useRef(props.onMapReady);
    onMapReadyRef.current = props.onMapReady;
    const onMapLoadedRef = React.useRef(props.onMapLoaded);
    onMapLoadedRef.current = props.onMapLoaded;
    const instanceRef = React.useRef<MockMapInstance | null>(null);
    if (!instanceRef.current) {
      const instance: MockMapInstance = {
        ready: false,
        loaded: false,
        mounted: true,
        initialRegion: props.initialRegion,
        cameraCalls: [],
        camera: props.initialRegion,
        fireMapReady: () => {
          if (instance.ready || !instance.mounted) return;
          instance.ready = true;
          setReady(true);
          onMapReadyRef.current?.();
          if (autoLoaded) {
            void Promise.resolve().then(() => instance.fireMapLoaded());
          }
        },
        fireMapLoaded: () => {
          // Tiles só são desenhados num mapa já pronto e ainda montado.
          if (!instance.ready || instance.loaded || !instance.mounted) return;
          instance.loaded = true;
          onMapLoadedRef.current?.();
        },
      };
      instanceRef.current = instance;
      maps.push(instance);
    }
    const instance = instanceRef.current;
    React.useImperativeHandle(ref, () => ({
      animateToRegion: (region: unknown, duration?: number) => {
        const applied = instance.ready;
        instance.cameraCalls.push({ region, duration, applied });
        if (applied) instance.camera = region;
      },
    }));
    React.useEffect(() => {
      if (autoReady) {
        void Promise.resolve().then(() => instance.fireMapReady());
      }
      return () => {
        instance.mounted = false;
      };
    }, [instance]);
    return React.createElement(
      View,
      // Locais Seguros v1: `onPress` repassado para os testes simularem o toque
      // no mapa (`fireEvent.press(map, { nativeEvent: { coordinate } })`).
      {
        testID: props.testID ?? "map-view",
        onPanDrag: props.onPanDrag,
        onPress: props.onPress,
      } as object,
      ready ? props.children : null,
    );
  });
  const stub = (name: string) => {
    // Foto de perfil (ADR 0022): props do marcador visíveis aos testes
    // (`tracksViewChanges`, `coordinate`, `title`, `pinColor`).
    const Component = (props: MockProps & Record<string, unknown>) =>
      React.createElement(
        View,
        {
          testID: props.testID ?? name,
          tracksViewChanges: props.tracksViewChanges,
          coordinate: props.coordinate,
          title: props.title,
          pinColor: props.pinColor,
        } as object,
        props.children,
      );
    Component.displayName = name;
    return Component;
  };
  // Marcador com `redraw()` imperativo (captura explícita do bitmap, como o
  // comando nativo). Os testes contam as chamadas em `__markerRedraws`.
  const markerRedraws: Array<string | undefined> = [];
  interface MockMarkerProps {
    children?: React.ReactNode;
    testID?: string;
    tracksViewChanges?: boolean;
    coordinate?: unknown;
    title?: string;
    pinColor?: string;
    /** Missão 05.03: marcador como bitmap pronto (`image`) e visibilidade. */
    image?: unknown;
    opacity?: number;
    anchor?: unknown;
  }
  const Marker = React.forwardRef<unknown, MockMarkerProps>(function MockMarker(props, ref) {
    React.useImperativeHandle(ref, () => ({
      redraw: () => {
        markerRedraws.push(props.testID);
      },
    }));
    return React.createElement(
      View,
      {
        testID: props.testID ?? "map-marker",
        tracksViewChanges: props.tracksViewChanges,
        coordinate: props.coordinate,
        title: props.title,
        pinColor: props.pinColor,
        image: props.image,
        opacity: props.opacity,
        anchor: props.anchor,
      } as object,
      props.children,
    );
  });
  return {
    __esModule: true,
    default: MapView,
    Marker,
    __markerRedraws: markerRedraws,
    Circle: stub("map-circle"),
    Polyline: stub("map-polyline"),
    __maps: maps,
    __setAutoReady: (value: boolean) => {
      autoReady = value;
    },
    __setAutoLoaded: (value: boolean) => {
      autoLoaded = value;
    },
  };
});

// Foto de perfil (ADR 0022): seletor e manipulador nativos falsos. Por padrão
// a pessoa cancela; os testes trocam o retorno com `mockResolvedValueOnce`.
jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({
    granted: true,
    canAskAgain: true,
    status: "granted",
  })),
  launchCameraAsync: jest.fn(async () => ({ canceled: true, assets: null })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: null })),
}));
jest.mock("expo-image-manipulator", () => ({
  SaveFormat: { JPEG: "jpeg", PNG: "png", WEBP: "webp" },
  manipulateAsync: jest.fn(async () => ({
    uri: "file:///cache/manipulada.jpg",
    width: 512,
    height: 512,
    // "/9j/" = início de um JPEG em Base64 (sintético; não é uma foto real).
    base64: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U",
  })),
}));

// Área segura: sem insets nos testes; SafeAreaView vira um View.
jest.mock("react-native-safe-area-context", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    __esModule: true,
    SafeAreaProvider: ({ children }: { children?: React.ReactNode }) =>
      React.createElement(React.Fragment, null, children),
    SafeAreaView: ({
      children,
      style,
    }: {
      children?: React.ReactNode;
      style?: import("react-native").StyleProp<import("react-native").ViewStyle>;
    }) => React.createElement(View, { style, testID: "safe-area-view" }, children),
    useSafeAreaInsets: () => insets,
    initialWindowMetrics: { frame: { x: 0, y: 0, width: 0, height: 0 }, insets },
  };
});

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { extra: {} }, easConfig: null },
}));

// Phase 4 — push: token SINTÉTICO, nenhuma chamada real à Expo.
jest.mock("expo-notifications", () => ({
  AndroidImportance: { MAX: 5 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
  getPermissionsAsync: jest.fn(async () => ({
    status: "undetermined",
    granted: false,
    canAskAgain: true,
  })),
  requestPermissionsAsync: jest.fn(async () => ({
    status: "denied",
    granted: false,
    canAskAgain: true,
  })),
  setNotificationChannelAsync: jest.fn(async () => null),
  setNotificationHandler: jest.fn(),
  getExpoPushTokenAsync: jest.fn(async () => ({
    type: "expo",
    data: "ExponentPushToken[teste-sintetico-0001]",
  })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
}));
