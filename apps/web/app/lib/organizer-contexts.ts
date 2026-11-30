import type { OrganizerContext } from "@biketrips/domain";

export function getCreatableOrganizerContexts(contexts: OrganizerContext[]): OrganizerContext[] {
  return contexts.filter((context) => context.capabilities.canCreateTrip);
}

export function selectOrganizerContext(
  contexts: OrganizerContext[],
  requestedId: string | undefined,
): OrganizerContext | undefined {
  return contexts.find((context) => context.organizer.id === requestedId) ?? contexts[0];
}

export function isAvailableOrganizerContext(contexts: OrganizerContext[], organizerId: string): boolean {
  return contexts.some((context) => context.organizer.id === organizerId);
}
