// The CpgEngine port (C-CLI), the store a run talks to: connect's target and the session it opens. The
// index, watch and engine modules all use them. Types only; see ../port.ts.

export interface StoreTarget {
  readonly host: string;
  readonly port: number;
  readonly graph: string;
}

export interface EngineSession {
  readonly target: StoreTarget;
  close(): Promise<void>;
}
