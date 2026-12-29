export type BoardChoice = { id: string; title: string };
export type Candidate = { id: string; email: string };
export type RouteAlias = { id: string; alias: string };
export type Route = RouteAlias & {
  sourceBoardId: string; targetBoardId: string; coordinatorId: string; enabled: boolean; version: number;
  sourceActive: boolean; targetActive: boolean; activeCoordinatorEmail: string | null;
};
export type Deadline = { deadline: string; timeZone: string; reason: string };
export type Draft = Deadline & { id: string; routeId: string; routeAlias: string; title: string; brief: string; version: number;
  routeVersion: number; routeReady: boolean };
export type Side = 'REQUESTER' | 'FULFILLER';
export type Status = 'AWAITING_AGREEMENT' | 'IN_PROGRESS' | 'IN_REVIEW' | 'ACCEPTED' | 'CANCELLED';
export type InboxItem = {
  id: string; title: string; status: Status; yourSide: Side; updatedAt: string; nextActor: string | null;
  deadlineActor: string | null; evidenceActor: string | null; yourDeadlineAction: boolean; yourEvidenceAction: boolean;
  agreedDeadline: string | null; agreedTimeZone: string | null; proposedDeadline: string | null; proposedTimeZone: string | null;
};
export type Proposal = Deadline & { id: string; revision: number; proposerSide: Side; proposer: string };
export type Shared = {
  id: string; workspaceId?: string; title: string; brief: string; status: Status; yourSide: Side; nextSide: Side | null;
  version: number; participants: { side: Side; email: string }[]; pending: Proposal | null;
  committed: Proposal | null; canDecide: boolean;
};
export type Recovery = { id: string; side: Side; status: Status; userId: string; email: string; version: number;
  sharedTitle: string | null; otherCandidateId: string | null };
export type Event = {
  id: string; actor: string; action: string; details: string | null; proposalRevision: number | null; deliveryRevision: number | null;
  deadline: string | null; timeZone: string | null; reason: string | null; createdAt: string;
};

export const statusLabels: Record<Status, string> = {
  AWAITING_AGREEMENT: 'Awaiting agreement', IN_PROGRESS: 'In progress', IN_REVIEW: 'In review',
  ACCEPTED: 'Accepted', CANCELLED: 'Cancelled',
};

export function sideLabel(side: Side) {
  return side === 'REQUESTER' ? 'Requester' : 'Fulfiller';
}

export function deadlineText(deadline: string, timeZone: string) {
  const date = new Date(deadline);
  try {
    const formatted = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date);
    return formatted + ' · ' + timeZone;
  } catch {
    return date.toISOString();
  }
}
