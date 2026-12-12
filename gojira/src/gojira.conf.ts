import type { GojiraConfig } from './types.js';

const config: GojiraConfig = {
  vaultDir: 'vault',
  currentSprint: '',
  domains: ['WAY', 'WB'],
  statuses: ['backlog', 'todo', 'in-progress', 'review', 'done', 'canceled'],
  taskTypes: ['story', 'bug', 'chore', 'research', 'prototype', 'grilling', 'errand'],
  assigneeAlias: '',
  knowledgeCategories: ['concept', 'pattern', 'flow', 'rule', 'decision'],
};

export default config;
