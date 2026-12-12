/**
 * Finds newly unlocked Rudin exercises when a student marks a concept/theorem note as read.
 */

export interface UnlockerGraphNode {
  id: string;
  title?: string;
  kind?: string;
}

export interface UnlockerGraphEdge {
  source: string;
  target: string;
  primaryRel?: string;
  isTyped?: boolean;
}

const UNLOCK_RELS = new Set([
  'rel_requires',
  'rel_applies_theorem',
  'rel_depends_proof',
  'rel_depends_def',
  'rel_depends_sig',
]);

export function findNewlyUnlockedExercises({
  newlyReadSlug,
  readSlugs,
  nodes,
  edges,
  maxItems = 3,
}: {
  newlyReadSlug: string;
  readSlugs: Iterable<string>;
  nodes: UnlockerGraphNode[];
  edges: UnlockerGraphEdge[];
  maxItems?: number;
}): Array<{ slug: string; title: string }> {
  const cleanRead = String(newlyReadSlug || '').trim();
  if (!cleanRead) return [];

  const readSet = new Set(readSlugs);
  readSet.add(cleanRead);

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const problemPrereqs = new Map<string, Set<string>>();

  for (const edge of edges) {
    const srcNode = nodeById.get(edge.source);
    const dstNode = nodeById.get(edge.target);
    if (!srcNode || !dstNode) continue;

    // Problem depends on concept/assertion via edge target or source
    if (srcNode.kind === 'problem' && edge.primaryRel && UNLOCK_RELS.has(edge.primaryRel)) {
      const set = problemPrereqs.get(srcNode.id) ?? new Set<string>();
      set.add(dstNode.id);
      problemPrereqs.set(srcNode.id, set);
    } else if (dstNode.kind === 'problem' && srcNode.id === cleanRead) {
      const set = problemPrereqs.get(dstNode.id) ?? new Set<string>();
      set.add(srcNode.id);
      problemPrereqs.set(dstNode.id, set);
    }
  }

  const unlocked: Array<{ slug: string; title: string }> = [];
  for (const [problemSlug, prereqs] of problemPrereqs.entries()) {
    if (readSet.has(problemSlug)) continue;
    if (!prereqs.has(cleanRead)) continue;
    const allMet = [...prereqs].every((req) => readSet.has(req));
    if (allMet) {
      const node = nodeById.get(problemSlug);
      unlocked.push({
        slug: problemSlug,
        title: node?.title || problemSlug,
      });
    }
  }

  return unlocked.slice(0, maxItems);
}
