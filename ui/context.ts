type Values = Record<string, boolean | number | string>;
type Unsubscribe = () => void;

interface Store {
  get(): Promise<Record<string, unknown>>;
  save(value: Record<string, unknown>): Promise<void>;
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
  onChange(fn: (key: string | null) => void): Unsubscribe;
}

interface Theme {
  scheme: "light" | "dark";
  locale: string;
  vars: Record<string, string>;
}

interface Frame {
  width: number;
  height: number;
  cells?: { w: number; h: number };
  mode?: "card" | "expanded";
}

interface OpenEvent {
  target: Record<string, unknown>;
  source: "user" | "agent" | "follow";
}

/** /__deskmate/sdk.js 的 connect() 返回值。 */
export interface PageContext {
  id: string;
  apiVersion: string;
  view: { id: string; session: string; project: string } | undefined;
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  broadcast(topic: string, data: unknown): Promise<void>;
  onMessage(topic: string, fn: (data: unknown) => void): Unsubscribe;
  settings: {
    get(): Values;
    set(key: string, value: Values[string]): Promise<Values>;
    onChange(fn: (values: Values) => void): Unsubscribe;
  };
  data: Store;
  cache: Store & {
    clear(): Promise<void>;
    onCleared(fn: () => void): Unsubscribe;
  };
  desktop: {
    open(card: string): Promise<void>;
    close(card: string): Promise<void>;
  };
  media: {
    now(): Promise<unknown>;
    control(action: "play" | "pause" | "toggle" | "next" | "previous"): Promise<void>;
    seek(positionMs: number): Promise<void>;
    positionAt(np: { positionMs: number; atMs: number; rate: number; durationMs?: number }, at?: number): number;
    onChange(fn: (nowPlaying: unknown, available: boolean) => void): Unsubscribe;
  };
  open(target: Record<string, unknown>, opts?: { session?: string }): Promise<unknown>;
  onOpen(fn: (event: OpenEvent) => void): Unsubscribe;
  theme(): Theme | undefined;
  onTheme(fn: (theme: Theme) => void): Unsubscribe;
  ui: {
    visible(): boolean;
    frame(): Frame | undefined;
    onVisibility(fn: (visible: boolean) => void): Unsubscribe;
    onFrame(fn: (frame: Frame) => void): Unsubscribe;
  };
}

export declare function connect(): Promise<PageContext>;
