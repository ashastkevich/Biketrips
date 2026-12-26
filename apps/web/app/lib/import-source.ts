import type {
  AttributionOption,
  TripAttributionEditor,
  TripDetail,
  TripLeader,
  TripOrganizer,
} from "@biketrips/domain";

import { unknownValueLabel } from "./labels";

/**
 * Source, organizer, club and leaders are four different things (PRD 13.5). The channel an
 * announcement came from is `importSource`; `organizer` is who the chain attributed the ride
 * to. Reading the channel out of `organizer` is the old model and shows a club as a channel.
 */
export interface ImportSourceView {
  channelName: string | null;
  channelUrl: string | null;
  postUrl: string | null;
}

export function describeImportSource(
  trip: Pick<TripDetail, "importSource" | "sourceUrl">,
): ImportSourceView {
  return {
    channelName: trip.importSource?.title ?? null,
    channelUrl: trip.importSource?.url ?? null,
    postUrl: trip.sourceUrl,
  };
}

export interface TripOrganizerView {
  id: string | null;
  displayName: string;
  kindLabel: string | null;
  isVerified: boolean;
}

export function describeTripOrganizer(organizer: TripOrganizer | null): TripOrganizerView {
  if (!organizer) {
    return { id: null, displayName: unknownValueLabel, kindLabel: null, isVerified: false };
  }
  return {
    id: organizer.id,
    displayName: organizer.displayName,
    kindLabel: organizer.kind === "club" ? "клуб" : organizer.kind === "person" ? "частный организатор" : null,
    isVerified: organizer.isVerified,
  };
}

export interface TripLeaderView {
  slug?: string;
  id: string;
  displayName: string;
  isPrimary: boolean;
}

/** Only active, public assignments are shown; the primary leader comes first. */
export function describeTripLeaders(leaders: TripLeader[]): TripLeaderView[] {
  return leaders
    .filter((leader) => leader.status === "active" && leader.isPublic)
    .slice()
    .sort((left, right) => Number(right.isPrimary) - Number(left.isPrimary))
    .map((leader) => ({
      id: leader.personOrganizerId,
      ...(leader.personOrganizerSlug ? { slug: leader.personOrganizerSlug } : {}),
      displayName: leader.displayName,
      isPrimary: leader.isPrimary,
    }));
}

/** How the post described each party, in the moderator's language. */
export const attributionRoleLabels: Record<string, string> = {
  organizer: "организатор",
  co_organizer: "соорганизатор",
  partner: "партнёр",
  mentioned: "упомянут",
  leader: "ведущий",
  co_leader: "соведущий",
  contact: "контакт",
  registration: "запись",
  questions: "вопросы",
  other: "контакт",
  assigned: "назначен ранее",
};

export interface AttributionOptionView extends AttributionOption {
  label: string;
}

export interface AttributionEditorView {
  postId: string;
  status: TripAttributionEditor["status"];
  reviewedAt: string | null;
  options: AttributionOptionView[];
  personOptions: AttributionOptionView[];
  registrationUrls: TripAttributionEditor["registrationUrls"];
  organizerRef: string;
  leaderRefs: string[];
  primaryLeaderRef: string;
}

function optionLabel(option: AttributionOption): string {
  return [
    option.displayName,
    option.kind === "club" ? "клуб" : null,
    attributionRoleLabels[option.role] ?? option.role,
  ].filter(Boolean).join(" · ");
}

/**
 * Preselects what the trip already has, so saving the form untouched changes nothing.
 * Only parties the post names can be chosen; a leader added by a club is not in this list
 * and is left alone by the API.
 */
export function describeAttributionEditor(
  trip: Pick<TripDetail, "organizer" | "leaders" | "attributionEditor">,
): AttributionEditorView | null {
  const editor = trip.attributionEditor;
  if (!editor) return null;
  const options = editor.options.map((option) => ({ ...option, label: optionLabel(option) }));
  const activeLeaders = trip.leaders.filter((leader) => leader.status === "active");
  const leaderIds = new Set(activeLeaders.map((leader) => leader.personOrganizerId));
  const primaryId = activeLeaders.find((leader) => leader.isPrimary)?.personOrganizerId ?? null;
  const matched = options.filter((option) => option.organizerId && leaderIds.has(option.organizerId));
  return {
    postId: editor.postId,
    status: editor.status,
    reviewedAt: editor.reviewedAt,
    options,
    personOptions: options.filter((option) => option.kind === "person"),
    registrationUrls: editor.registrationUrls,
    organizerRef: options.find((option) => option.organizerId && option.organizerId === trip.organizer?.id)?.ref ?? "",
    leaderRefs: matched.map((option) => option.ref),
    primaryLeaderRef: matched.find((option) => option.organizerId === primaryId)?.ref ?? "",
  };
}