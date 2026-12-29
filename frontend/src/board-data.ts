export const categories = {
  TODO: 'To do',
  ACTIVE: 'In progress',
  DONE: 'Done',
} as const;

export type Category = keyof typeof categories;
export type Priority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';
export type Column = { id: string; title: string; category: Category; position: number; version: number };
export type Card = {
  id: string;
  columnId: string;
  title: string;
  description: string;
  assigneeId: string | null;
  priority: Priority;
  dueDate: string | null;
  labelIds: string[];
  position: number | null;
  version: number;
  archived: boolean;
};
export type Snapshot = {
  board: { id: string; title: string; version: number };
  canWrite: boolean;
  canManage: boolean;
  columns: Column[];
  cards: Card[];
  labels: { id: string; name: string }[];
  assignees: { id: string; email: string }[];
  gateSummaries?: Record<string, { blockingCount: number; reviewHandoffId: string | null }>;
};
export type MoveCard = (card: Card, columnId: string, beforeId: string | null) => Promise<void>;
export type Comment = { id: string; author: string; body: string; createdAt: string };
export type Activity = { id: string; actor: string; summary: string; createdAt: string };

export function priorityText(priority: Priority) {
  return priority.charAt(0) + priority.slice(1).toLowerCase();
}

export function blockerText(count: number) {
  return count + (count === 1 ? ' required handoff' : ' required handoffs')
    + ' must clear before moving to In progress or Done.';
}
