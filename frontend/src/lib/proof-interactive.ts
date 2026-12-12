/**
 * Pure proof-lab helpers for Stepper, Parsons Scramble, and Dependency Mini-DAG.
 * Zero DOM dependencies so every algorithm is unit-tested in Node.
 */

export interface ProofAnchor {
  id: string;
  label: string;
}

export interface ProofStepInput {
  id: string;
  index: number;
  title: string;
  uses: string[];
  proves: string[];
  cites: string[];
  distractor: boolean;
  reason?: string;
}

export interface ProofGraphNode {
  id: string;
  kind: 'hyp' | 'step' | 'goal';
  label: string;
  layer: number;
  x: number;
  y: number;
  index?: number;
}

export interface ProofGraphEdge {
  key: string;
  from: string;
  to: string;
  claim: string;
}

export interface ProofGraph {
  nodes: ProofGraphNode[];
  edges: ProofGraphEdge[];
  width: number;
  height: number;
}

export interface HypothesisImpact {
  droppedHypId: string;
  affectedStepIds: Set<string>;
  affectedGoalIds: Set<string>;
  affectedEdgeKeys: Set<string>;
}

export interface ParsonsSubmissionItem {
  id: string;
  excluded: boolean;
}

export interface ParsonsValidationResult {
  valid: boolean;
  score: number;
  total: number;
  misplacedIds: string[];
  unexcludedDistractors: Array<{ id: string; reason: string }>;
  wronglyExcluded: string[];
}

function uniqueStrings(values: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const val = String(raw || '').trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

/**
 * Builds a layered left-to-right DAG connecting `:hyp` anchors, non-distractor
 * `::::step` nodes, and `:goal` anchors via `uses` and `proves` claims.
 */
export function buildProofGraph({
  hypotheses = [],
  steps = [],
  goals = [],
}: {
  hypotheses?: ProofAnchor[];
  steps?: ProofStepInput[];
  goals?: ProofAnchor[];
}): ProofGraph {
  const realSteps = steps.filter((s) => !s.distractor);
  const hypMap = new Map<string, ProofAnchor>();
  for (const h of hypotheses) {
    if (h?.id) hypMap.set(h.id, h);
  }
  const goalMap = new Map<string, ProofAnchor>();
  for (const g of goals) {
    if (g?.id) goalMap.set(g.id, g);
  }

  // Track which claims are proved by which steps
  const claimProducers = new Map<string, string[]>();
  for (const step of realSteps) {
    for (const p of uniqueStrings(step.proves)) {
      const list = claimProducers.get(p) ?? [];
      list.push(step.id);
      claimProducers.set(p, list);
    }
  }

  // Discover implicit hypotheses referenced in `uses` if not explicitly listed
  for (const step of realSteps) {
    for (const u of uniqueStrings(step.uses)) {
      if (!hypMap.has(u) && !claimProducers.has(u)) {
        hypMap.set(u, { id: u, label: u });
      }
    }
  }

  const edges: ProofGraphEdge[] = [];
  const edgeSeen = new Set<string>();
  const addEdge = (from: string, to: string, claim: string) => {
    const key = `${from}->${to}:${claim}`;
    if (edgeSeen.has(key) || from === to) return;
    edgeSeen.add(key);
    edges.push({ key, from, to, claim });
  };

  for (const step of realSteps) {
    for (const u of uniqueStrings(step.uses)) {
      if (hypMap.has(u)) {
        addEdge(u, step.id, u);
      }
      const producers = claimProducers.get(u) ?? [];
      for (const prodId of producers) {
        addEdge(prodId, step.id, u);
      }
    }
    for (const p of uniqueStrings(step.proves)) {
      if (goalMap.has(p)) {
        addEdge(step.id, p, p);
      }
    }
  }

  // Fallback: if goals exist with no explicit `proves -> goal` edges, link terminal step(s)
  if (realSteps.length > 0 && goalMap.size > 0) {
    for (const gId of goalMap.keys()) {
      const hasIncoming = edges.some((e) => e.to === gId);
      if (!hasIncoming) {
        const lastStep = realSteps[realSteps.length - 1];
        addEdge(lastStep.id, gId, gId);
      }
    }
  }

  // Assign topological layers for steps using Kahn-style longest path from layer 0
  const stepLayer = new Map<string, number>();
  for (const step of realSteps) {
    stepLayer.set(step.id, 1);
  }
  for (let pass = 0; pass < realSteps.length; pass += 1) {
    let changed = false;
    for (const edge of edges) {
      if (stepLayer.has(edge.from) && stepLayer.has(edge.to)) {
        const nextLayer = (stepLayer.get(edge.from) ?? 1) + 1;
        if (nextLayer > (stepLayer.get(edge.to) ?? 1)) {
          stepLayer.set(edge.to, nextLayer);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  const maxStepLayer = realSteps.reduce(
    (max, s) => Math.max(max, stepLayer.get(s.id) ?? 1),
    1,
  );
  const goalLayer = realSteps.length > 0 ? maxStepLayer + 1 : 1;

  const buckets = new Map<
    number,
    Array<{ id: string; kind: 'hyp' | 'step' | 'goal'; label: string; index?: number }>
  >();
  const pushToLayer = (
    layer: number,
    entry: { id: string; kind: 'hyp' | 'step' | 'goal'; label: string; index?: number },
  ) => {
    const arr = buckets.get(layer) ?? [];
    arr.push(entry);
    buckets.set(layer, arr);
  };

  for (const h of hypMap.values()) {
    pushToLayer(0, { id: h.id, kind: 'hyp', label: h.label });
  }
  for (const step of realSteps) {
    pushToLayer(stepLayer.get(step.id) ?? 1, {
      id: step.id,
      kind: 'step',
      label: step.title,
      index: step.index,
    });
  }
  for (const g of goalMap.values()) {
    pushToLayer(goalLayer, { id: g.id, kind: 'goal', label: g.label });
  }

  const layerCount = Math.max(1, goalLayer + 1);
  const colSpacing = 190;
  const rowSpacing = 66;
  const padX = 96;
  const padY = 44;

  let maxRows = 1;
  for (const arr of buckets.values()) {
    if (arr.length > maxRows) maxRows = arr.length;
  }

  const width = padX * 2 + Math.max(0, layerCount - 1) * colSpacing;
  const height = Math.max(140, padY * 2 + Math.max(0, maxRows - 1) * rowSpacing);

  const nodes: ProofGraphNode[] = [];
  for (const [layer, entries] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const colHeight = (entries.length - 1) * rowSpacing;
    const startY = (height - colHeight) / 2;
    const x = padX + layer * colSpacing;
    entries.forEach((entry, idx) => {
      nodes.push({
        id: entry.id,
        kind: entry.kind,
        label: entry.label,
        layer,
        x,
        y: startY + idx * rowSpacing,
        ...(entry.index !== undefined ? { index: entry.index } : {}),
      });
    });
  }

  return { nodes, edges, width, height };
}

/**
 * Traverses downstream dependencies when `droppedHypId` is removed from the theorem.
 */
export function computeDropHypothesisImpact(
  graph: ProofGraph,
  droppedHypId: string,
): HypothesisImpact {
  const affectedStepIds = new Set<string>();
  const affectedGoalIds = new Set<string>();
  const affectedEdgeKeys = new Set<string>();
  if (!droppedHypId) {
    return { droppedHypId, affectedStepIds, affectedGoalIds, affectedEdgeKeys };
  }

  const nodeKindById = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const outgoing = new Map<string, ProofGraphEdge[]>();
  for (const edge of graph.edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }

  const queue: string[] = [droppedHypId];
  const visited = new Set<string>([droppedHypId]);

  while (queue.length > 0) {
    const current = queue.shift() as string;
    const nextEdges = outgoing.get(current) ?? [];
    for (const edge of nextEdges) {
      affectedEdgeKeys.add(edge.key);
      const kind = nodeKindById.get(edge.to);
      if (kind === 'step') affectedStepIds.add(edge.to);
      if (kind === 'goal') affectedGoalIds.add(edge.to);
      if (!visited.has(edge.to)) {
        visited.add(edge.to);
        queue.push(edge.to);
      }
    }
  }

  return {
    droppedHypId,
    affectedStepIds,
    affectedGoalIds,
    affectedEdgeKeys,
  };
}

/**
 * Deterministic-capable Fisher-Yates shuffle for Parsons proof scramble.
 * Guarantees the order differs from the input when `steps.length >= 2`.
 */
export function createParsonsShuffle<T extends { id: string }>(steps: T[], seed?: number): T[] {
  const copy = [...steps];
  if (copy.length < 2) return copy;

  let state = (seed ?? Date.now()) >>> 0 || 1;
  const nextRand = () => {
    if (seed === undefined) return Math.random();
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };

  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }

  const sameOrder = copy.every((item, idx) => item.id === steps[idx].id);
  if (sameOrder) {
    [copy[0], copy[1]] = [copy[1], copy[0]];
  }
  return copy;
}

/**
 * Validates submitted Parsons proof ordering and distractor exclusions.
 * Respects intra-proof `uses -> proves` dependencies when present and falls back
 * to canonical relative order for steps without explicit intra-proof links.
 */
export function validateParsonsOrder(
  submitted: ParsonsSubmissionItem[],
  originalSteps: ProofStepInput[],
): ParsonsValidationResult {
  const stepById = new Map(originalSteps.map((s) => [s.id, s]));
  const realOriginalIndex = new Map<string, number>();
  const provesProducer = new Map<string, string>();

  let realIdx = 0;
  for (const step of originalSteps) {
    if (step.distractor) continue;
    realOriginalIndex.set(step.id, realIdx++);
    for (const p of uniqueStrings(step.proves)) {
      if (!provesProducer.has(p)) provesProducer.set(p, step.id);
    }
  }

  const unexcludedDistractors: Array<{ id: string; reason: string }> = [];
  const wronglyExcluded: string[] = [];
  const keptSteps: ProofStepInput[] = [];

  for (const item of submitted) {
    const orig = stepById.get(item.id);
    if (!orig) continue;
    if (orig.distractor) {
      if (!item.excluded) {
        unexcludedDistractors.push({ id: orig.id, reason: orig.reason || '' });
      }
      continue;
    }
    if (item.excluded) {
      wronglyExcluded.push(orig.id);
      continue;
    }
    keptSteps.push(orig);
  }

  // Catch any real steps missing completely from submission
  const keptIds = new Set(keptSteps.map((s) => s.id));
  for (const step of originalSteps) {
    if (!step.distractor && !keptIds.has(step.id) && !wronglyExcluded.includes(step.id)) {
      wronglyExcluded.push(step.id);
    }
  }

  const misplacedIds = new Set<string>();
  const seenStepIds = new Set<string>();
  let lastLinearOrigIdx = -1;

  for (const step of keptSteps) {
    const intraPrereqs = uniqueStrings(step.uses)
      .map((u) => provesProducer.get(u))
      .filter((pid): pid is string => Boolean(pid) && pid !== step.id);

    if (intraPrereqs.length > 0) {
      for (const prereqId of intraPrereqs) {
        if (!seenStepIds.has(prereqId)) {
          misplacedIds.add(step.id);
        }
      }
    } else {
      const origIdx = realOriginalIndex.get(step.id) ?? 0;
      if (origIdx < lastLinearOrigIdx) {
        misplacedIds.add(step.id);
      } else {
        lastLinearOrigIdx = origIdx;
      }
    }
    seenStepIds.add(step.id);
  }

  const total = originalSteps.length;
  const penaltyCount =
    unexcludedDistractors.length + wronglyExcluded.length + misplacedIds.size;
  const score = Math.max(0, total - penaltyCount);
  const valid =
    unexcludedDistractors.length === 0 &&
    wronglyExcluded.length === 0 &&
    misplacedIds.size === 0 &&
    total > 0;

  return {
    valid,
    score,
    total,
    misplacedIds: [...misplacedIds],
    unexcludedDistractors,
    wronglyExcluded,
  };
}
