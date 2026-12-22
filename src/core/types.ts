export interface ReadProof {
  readonly contract: string;
  readonly cwd: string;
  readonly path: string;
  readonly argsKey: string;
  readonly epoch: string;
  readonly reliablePath: boolean;
  readonly complete: boolean;
  readonly metadataKey: string;
}

export interface Region {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'toolResult' | 'custom';
  readonly tool?: string;
  readonly text: string;
  readonly turn: number;
  readonly exchange: string;
  readonly batch: string;
  readonly completed: boolean;
  readonly current: boolean;
  readonly singleText: boolean;
  readonly error: boolean;
  readonly protectedDocument: boolean;
  readonly edited: boolean;
  readonly restored: boolean;
  readonly proof?: ReadProof;
}

export interface AnchorDependency {
  readonly targetId: string;
  readonly anchorId: string;
  readonly originalText: string;
}

export interface Snapshot {
  readonly protectedAnchorIds?: ReadonlySet<string>;
  readonly regions: readonly Region[];
  readonly anchors: readonly AnchorDependency[];
  readonly valid: boolean;
}

export interface PlanOptions {
  readonly protectRecentTokens: number;
  readonly protectRecentExecutionTurns: number;
  readonly minRegionTokens: number;
  readonly minSavingsTokens: number;
  readonly targetSavingsTokens: number;
  readonly maxEditsPerBoundary: number;
  readonly maxScanEntries: number;
  readonly maxScanBytes: number;
}

export interface PlannedEdit {
  readonly targetId: string;
  readonly anchorId: string;
  readonly originalHash: string;
  readonly replacement: string;
  readonly savings: number;
}

export interface ShakePlan {
  readonly edits: readonly PlannedEdit[];
  readonly estimatedSavings: number;
  readonly reason: 'planned' | 'no_candidates' | 'below_threshold' | 'invalid_snapshot' | 'anchor_conflict' | 'unsafe_plan';
}
