import type { KnowledgeData, TaskData } from '../types.js';

/**
 * Namespaces this module owns. A tag whose first `/`-segment is listed here is
 * rebuilt from frontmatter on every write; anything else is carried through
 * untouched.
 *
 * Scoping by namespace rather than preserving unknown tags wholesale is what lets a
 * re-domained task lose its stale `domain/PAY` while a hand-applied `triage/…` tag
 * survives.
 */
const TASK_DERIVED_NS = ['domain', 'status', 'type', 'assignee'];
const KNOWLEDGE_DERIVED_NS = ['knowledge', 'domain'];

/** Append the tags we don't own, in their original order, skipping duplicates. */
function withCarriedTags(derived: string[], existing: string[] | undefined, ownedNs: string[]): string[] {
  if (!existing?.length) return derived;

  const seen = new Set(derived);
  const tags = [...derived];

  for (const tag of existing) {
    if (typeof tag !== 'string' || seen.has(tag)) continue;
    if (ownedNs.includes(tag.split('/')[0])) continue;
    seen.add(tag);
    tags.push(tag);
  }

  return tags;
}

export function buildTaskTags(
  data: Pick<TaskData, 'domain' | 'status' | 'type' | 'assignee'>,
  existing?: string[],
): string[] {
  const derived = [`domain/${data.domain}`, `status/${data.status}`, `type/${data.type}`];
  if (data.assignee) derived.push(`assignee/${data.assignee}`);
  return withCarriedTags(derived, existing, TASK_DERIVED_NS);
}

export function buildKnowledgeTags(
  data: Pick<KnowledgeData, 'category' | 'domain'>,
  existing?: string[],
): string[] {
  const derived = [`knowledge/${data.category}`, `domain/${data.domain}`];
  return withCarriedTags(derived, existing, KNOWLEDGE_DERIVED_NS);
}
