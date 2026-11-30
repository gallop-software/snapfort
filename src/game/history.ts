import type { BuildOp } from "./buildState";

/** Anything operations can be applied to: the build state, or a wrapper that also sends them to the server. */
export interface OpTarget {
  apply(op: BuildOp): BuildOp | null;
}

/**
 * One player's own changes to the build. (There is no undo: taking back the
 * last piece took it from under whoever was running on it. A wrong piece is
 * aimed at and removed.)
 */
export class History {
  constructor(private readonly state: OpTarget) {}

  /** Applies a new operation. Returns false when the state rejects it. */
  do(op: BuildOp): boolean {
    return this.state.apply(op) !== null;
  }
}
