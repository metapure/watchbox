export interface GojiraConfig {
  vaultDir: string;
  preset?: 'tracker' | 'research' | 'exam' | 'general';
  currentSprint: string;
  domains: string[];
  statuses: string[];
  taskTypes: string[];
  assigneeAlias?: string;
  knowledgeCategories?: string[];
}

export const DEFAULT_KNOWLEDGE_CATEGORIES = ['concept', 'pattern', 'flow', 'rule', 'decision'] as const;

export interface TaskData {
  id: string;
  aliases: string[];
  title: string;
  type: string;
  status: string;
  domain: string;
  assignee: string;
  sprint: string;
  parent: string;
  points: number;
  blocked_by: string[];
  tags: string[];
  created: string;
  updated: string;
  carried_from?: string;
  /** Transient flag set by loadTasks — not persisted to disk. */
  _carryOver?: boolean;
}

export interface EpicData {
  id: string;
  aliases: string[];
  title: string;
  domain: string;
  status: string;
  created: string;
}

export interface SprintData {
  id: string;
  aliases: string[];
  goal: string;
  status: string;
  start: string;
  end: string;
  created: string;
}

export interface KnowledgeData {
  id: string;
  aliases: string[];
  term: string;
  category: string;
  domain: string;
  related: string[];
  tags: string[];
  created: string;
  updated: string;
}

export type NormalizeResult =
  | { id: string; error?: undefined; ambiguous?: undefined; candidates?: undefined }
  | { error: string; id?: undefined; ambiguous?: undefined; candidates?: undefined }
  | { ambiguous: true; candidates: string[]; id?: undefined; error?: undefined };

export type ColorFn = (s: string) => string;
