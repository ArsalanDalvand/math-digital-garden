import { getPedagogicalTier } from './dag-layout.ts';
import { getDirectedDependency } from './path-tracer.ts';
import type { GraphLink, GraphNode } from './types.ts';

export type FrontierStatus = 'completed' | 'ready' | 'locked';

export interface FrontierSuggestion {
  id: string;
  title: string;
  kind: string;
  unlocksCount: number;
}

export interface FrontierSummary {
  statusById: Record<string, FrontierStatus>;
  counts: {
    completed: number;
    ready: number;
    locked: number;
  };
  bestNext: FrontierSuggestion | null;
}

const READING_MINUTES_BY_KIND: Record<string, number> = {
  concept: 6,
  assertion: 7,
  proof: 8,
  problem: 5,
  solution: 5,
  visual_lab: 5,
  example: 4,
  counterexample: 4,
  remark: 4,
  collection: 7,
  roadmap: 5,
};

/**
 * Classifies each node into `completed`, `ready` (all direct prerequisites completed),
 * or `locked`, and chooses the highest-leverage `bestNext` node on the learning frontier.
 */
export function computeLearningFrontier(
  nodes: GraphNode[],
  links: GraphLink[],
  completedIds: Iterable<string>,
): FrontierSummary {
  const completed = new Set(completedIds);
  const nodeById = new Map<string, GraphNode>();
  const prereqsByNode = new Map<string, Set<string>>();
  const dependentsByNode = new Map<string, Set<string>>();

  for (const n of nodes) {
    nodeById.set(n.id, n);
    prereqsByNode.set(n.id, new Set());
    dependentsByNode.set(n.id, new Set());
  }

  for (const link of links) {
    const dep = getDirectedDependency(link);
    if (!dep) continue;
    if (!nodeById.has(dep.prereqId) || !nodeById.has(dep.dependentId)) continue;
    prereqsByNode.get(dep.dependentId)?.add(dep.prereqId);
    dependentsByNode.get(dep.prereqId)?.add(dep.dependentId);
  }

  const statusById: Record<string, FrontierStatus> = {};
  let completedCount = 0;
  let readyCount = 0;
  let lockedCount = 0;
  const readyCandidates: FrontierSuggestion[] = [];

  for (const node of nodes) {
    if (completed.has(node.id)) {
      statusById[node.id] = 'completed';
      completedCount += 1;
      continue;
    }

    const prereqs = prereqsByNode.get(node.id) ?? new Set<string>();
    const allMet = [...prereqs].every((pId) => completed.has(pId));
    if (allMet) {
      statusById[node.id] = 'ready';
      readyCount += 1;
      const unlocksCount = dependentsByNode.get(node.id)?.size ?? 0;
      readyCandidates.push({
        id: node.id,
        title: node.title,
        kind: node.kind,
        unlocksCount,
      });
    } else {
      statusById[node.id] = 'locked';
      lockedCount += 1;
    }
  }

  const isNavigationalHub = (kind: string) => kind === 'roadmap' || kind === 'collection';

  readyCandidates.sort((a, b) => {
    const aHub = isNavigationalHub(a.kind) ? 1 : 0;
    const bHub = isNavigationalHub(b.kind) ? 1 : 0;
    if (aHub !== bHub) return aHub - bHub;
    if (b.unlocksCount !== a.unlocksCount) return b.unlocksCount - a.unlocksCount;
    const tierDiff = getPedagogicalTier(a.kind) - getPedagogicalTier(b.kind);
    if (tierDiff !== 0) return tierDiff;
    return a.title.localeCompare(b.title, 'fa');
  });

  return {
    statusById,
    counts: {
      completed: completedCount,
      ready: readyCount,
      locked: lockedCount,
    },
    bestNext: readyCandidates[0] ?? null,
  };
}

/**
 * Estimates total and remaining reading time in minutes along a path/checklist.
 */
export function estimatePathReadingMinutes(
  steps: Array<{ id?: string; nodeId?: string; kind?: string }>,
  completedIds: Iterable<string> = [],
): {
  totalMinutes: number;
  remainingMinutes: number;
  totalCount: number;
  remainingCount: number;
} {
  const completed = new Set(completedIds);
  let totalMinutes = 0;
  let remainingMinutes = 0;
  let remainingCount = 0;

  for (const step of steps) {
    const id = step.nodeId || step.id || '';
    const mins = READING_MINUTES_BY_KIND[step.kind || ''] ?? 6;
    totalMinutes += mins;
    if (!id || !completed.has(id)) {
      remainingMinutes += mins;
      remainingCount += 1;
    }
  }

  return {
    totalMinutes,
    remainingMinutes,
    totalCount: steps.length,
    remainingCount,
  };
}
