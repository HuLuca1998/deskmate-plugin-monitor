import type { Snapshot } from "./shared.ts";

/** 1.6 成员可选，保留旧宿主的页面接口。 */
export interface PageContext {
  ui?: {
    visible?(): boolean;
    onVisibility?(fn: (visible: boolean) => void): () => void;
  };
  broadcast?(topic: string, data: unknown): Promise<void>;
  onMessage?(topic: string, fn: (data: unknown) => void): () => void;
  settings: {
    get(): Record<string, unknown>;
    onChange(fn: (values: Record<string, unknown>) => void): () => void;
  };
  cache: {
    read(key: string): Promise<unknown>;
    onCleared(fn: () => void): () => void;
  };
  system: {
    snapshot(): Promise<Snapshot>;
    onSnapshot(fn: (snapshot: Snapshot) => void): () => void;
  };
  desktop: { open(card: string): Promise<void> };
}
