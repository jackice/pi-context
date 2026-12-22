export type RequestStatus = 'none' | 'pending' | 'cancelled' | 'no-op' | 'applied' | 'partial' | 'failed';
export function createBoundaryController() {
  let scope: string | undefined;
  let manual: RequestStatus = 'none';
  let submittedBatch: string | undefined;
  return {
    reset(): void { scope = undefined; manual = 'none'; submittedBatch = undefined; },
    requestManual(nextScope: string): boolean {
      if (scope === nextScope && manual === 'pending') return false;
      scope = nextScope; manual = 'pending'; submittedBatch = undefined;
      return true;
    },
    cancelManual(): boolean {
      if (manual !== 'pending' || submittedBatch !== undefined) return false;
      manual = 'cancelled';
      return true;
    },
    switchScope(nextScope: string): void {
      if (scope !== nextScope && manual === 'pending') manual = 'cancelled';
      if (scope !== nextScope) submittedBatch = undefined;
      scope = nextScope;
    },
    status(): { manual: RequestStatus; batchId: string | undefined } { return { manual, batchId: submittedBatch }; },
    canSubmit(gate: { outcome: string; pending: boolean; compaction: boolean }): boolean {
      return manual === 'pending' && submittedBatch === undefined && gate.outcome === 'completed' && !gate.pending && !gate.compaction;
    },
    submitted(batch: string): void {
      if (manual === 'pending') submittedBatch = batch;
    },
    noCandidates(): void {
      if (manual === 'pending' && submittedBatch === undefined) manual = 'no-op';
    },
    reconciled(batch: string, outcome: 'missing' | 'applied' | 'partial' | 'failed'): void {
      if (batch !== submittedBatch || manual !== 'pending') return;
      manual = outcome === 'missing' ? 'failed' : outcome;
      submittedBatch = undefined;
    },
  };
}
