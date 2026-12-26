import type {
  AdminOrganizerClaimRequest,
  SourceRevisionPreview,
  ClaimStatus,
  CreateParticipantInput,
  CreateTripInput,
  CreateTripLeaderInput,
  City,
  ClubAuditEvent,
  ClubImportOverview,
  SourceSyncMode,
  ClubInvitationInput,
  ClubInvitationPreview,
  ClubMember,
  CreateClubInput,
  ImportedPostAttribution,
  ImportRunResult,
  AdminAnalytics,
  AnalyticsPeriod,
  ImportRegistry,
  DuplicateReview,
  RegistryReview,
  ImportSourceSummary,
  ImportSourceInput,
  ImportSourceOptions,
  ImportPreviewPost,
  InvitationPreview,
  LeadingTrip,
  ManualAttributionInput,
  OrganizerClaimRequest,
  OrganizerClaimVerification,
  OrganizerProfile,
  OrganizerContext,
  ParticipantStatus,
  TripDetail,
  TripFilters,
  TripLeader,
  TripLeaderInvitationPreview,
  TripParticipant,
  TripSummary,
  UpdateOrganizerProfileInput,
  UpdateTripInput,
  UpdateTripLeaderInput,
} from "@biketrips/domain";

export interface ApiClientOptions {
  baseUrl: string;
  fetcher?: typeof fetch;
  authToken?: string;
}

export interface HealthResponse {
  status: "ok";
  service: string;
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export class BikeTripsApiClient {
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly authToken?: string;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.fetcher = options.fetcher ?? fetch;
    this.authToken = options.authToken;
  }

  async health(): Promise<HealthResponse> {
    return this.get<HealthResponse>("/health");
  }

  async listCities(): Promise<City[]> {
    return this.get<City[]>("/cities");
  }

  async listTrips(filters: TripFilters = {}): Promise<TripSummary[]> {
    return this.get<TripSummary[]>(this.withQuery("/trips", filters));
  }

  /** The public feed as full trip cards in one request (the session, if any, unlocks own contacts). */
  async listTripFeed(filters: TripFilters = {}): Promise<TripDetail[]> {
    return this.get<TripDetail[]>(this.withQuery("/trips/feed", filters), Boolean(this.authToken));
  }

  async getTrip(slugOrId: string): Promise<TripDetail> {
    return this.get<TripDetail>(
      `/trips/${encodeURIComponent(slugOrId)}`,
      Boolean(this.authToken),
    );
  }

  async listMyTrips(): Promise<TripDetail[]> {
    return this.get<TripDetail[]>("/trips/mine", true);
  }

  async createTrip(input: CreateTripInput): Promise<TripDetail> {
    return this.post<TripDetail>("/trips", input, true);
  }

  async createTripWithRouteFile(
    input: CreateTripInput,
    routeFile: File | undefined,
    coverImageFile?: File,
  ): Promise<TripDetail> {
    const formData = new FormData();
    formData.set("payload", JSON.stringify(input));
    if (routeFile) formData.set("routeGpxFile", routeFile);
    if (coverImageFile) formData.set("coverImageFile", coverImageFile);

    return this.postForm<TripDetail>("/trips/with-route-file", formData, true);
  }

  async updateTrip(id: string, input: UpdateTripInput): Promise<TripDetail> {
    return this.patch<TripDetail>(`/trips/${encodeURIComponent(id)}`, input, true);
  }

  async updateTripWithRouteFile(
    id: string,
    input: UpdateTripInput,
    options: { routeFile?: File; coverImageFile?: File; removeRouteFile?: boolean } = {},
  ): Promise<TripDetail> {
    const formData = new FormData();
    formData.set("payload", JSON.stringify(input));
    if (options.routeFile) formData.set("routeGpxFile", options.routeFile);
    if (options.coverImageFile) formData.set("coverImageFile", options.coverImageFile);
    if (options.removeRouteFile) formData.set("removeRouteFile", "true");

    return this.patchForm<TripDetail>(
      `/trips/${encodeURIComponent(id)}/with-route-file`,
      formData,
      true,
    );
  }

  async publishTrip(id: string): Promise<TripDetail> {
    return this.post<TripDetail>(`/trips/${encodeURIComponent(id)}/publish`, {}, true);
  }

  async submitTripForReview(id: string): Promise<TripDetail> {
    return this.post<TripDetail>(`/trips/${encodeURIComponent(id)}/submit-review`, {}, true);
  }

  async withdrawTripReview(id: string): Promise<TripDetail> {
    return this.post<TripDetail>(`/trips/${encodeURIComponent(id)}/withdraw-review`, {}, true);
  }

  async takeOverTrip(id: string, organizerId: string): Promise<TripDetail> {
    return this.post<TripDetail>(`/trips/${encodeURIComponent(id)}/take-over`, { organizerId }, true);
  }

  async previewTripSourceRevision(id: string): Promise<SourceRevisionPreview> {
    return this.get(`/trips/${encodeURIComponent(id)}/source-sync/review`, true);
  }

  async reviewTripSourceRevision(id: string, apply: boolean, version: string, groups?: string[]): Promise<{ id: string; tripId: string; applied: boolean }> {
    return this.post(`/trips/${encodeURIComponent(id)}/source-sync/review`, { apply, version, groups }, true);
  }

  async getAdminAnalytics(days: AnalyticsPeriod): Promise<AdminAnalytics> {
    return this.get(`/admin/analytics?days=${days}`, true);
  }

  async getImportRegistry(): Promise<ImportRegistry> {
    return this.get("/admin/import-registry", true);
  }

  async getRegistryReview(id: string): Promise<RegistryReview> {
    return this.get("/admin/import-registry/" + encodeURIComponent(id), true);
  }

  async mergeOrganizer(source: string, target: string, reauthToken: string): Promise<void> {
    return this.post(`/admin/organizers/${encodeURIComponent(source)}/merge/${encodeURIComponent(target)}`, { reauthToken }, true);
  }

  async listTripsForModeration(): Promise<TripDetail[]> {
    return this.get<TripDetail[]>("/admin/trips/moderation", true);
  }

  async listDuplicates() {
    return this.get<DuplicateReview[]>("/admin/imported-posts/duplicates", true);
  }

  async decideDuplicate(id: string, version: string, decision: string) {
    return this.post(`/admin/imported-posts/${encodeURIComponent(id)}/duplicate`, { version, decision }, true);
  }

  async importOptions(): Promise<ImportSourceOptions> {
    return this.get("/admin/imports/options", true);
  }

  async previewImport(handle: string, extract: boolean): Promise<ImportPreviewPost[]> {
    return this.post("/admin/imports/preview", { handle, extract }, true);
  }

  async saveImportSource(input: ImportSourceInput, id?: string, version?: string): Promise<{id:string}> {
    return id
      ? this.post(`/admin/imports/${encodeURIComponent(id)}/settings`, { ...input, version }, true)
      : this.post("/admin/imports", input, true);
  }

  async listImportSources(): Promise<ImportSourceSummary[]> {
    return this.get<ImportSourceSummary[]>("/admin/imports", true);
  }

  async reviewImportedPostAttribution(id: string, organizerId: string | null): Promise<ImportedPostAttribution> {
    return this.post<ImportedPostAttribution>(`/admin/imported-posts/${encodeURIComponent(id)}/attribution`, { organizerId }, true);
  }

  async applyManualTripAttribution(
    id: string,
    input: ManualAttributionInput,
  ): Promise<{ tripId: string; organizerId: string | null; status: "resolved" | "unknown" | "needs_review" }> {
    return this.post(`/admin/imported-posts/${encodeURIComponent(id)}/attribution/manual`, input, true);
  }

  async runImport(sourceId: string): Promise<ImportRunResult> {
    return this.post<ImportRunResult>(`/admin/imports/${encodeURIComponent(sourceId)}/run`, {}, true);
  }

  async approveTrip(id: string): Promise<TripDetail> {
    return this.post<TripDetail>(`/admin/trips/${encodeURIComponent(id)}/approve`, {}, true);
  }

  async requestTripChanges(id: string, comment: string): Promise<TripDetail> {
    return this.post<TripDetail>(
      `/admin/trips/${encodeURIComponent(id)}/request-changes`,
      { comment },
      true,
    );
  }

  async rejectTrip(id: string, comment: string): Promise<TripDetail> {
    return this.post<TripDetail>(
      `/admin/trips/${encodeURIComponent(id)}/reject`,
      { comment },
      true,
    );
  }

  async cancelTrip(id: string): Promise<TripDetail> {
    return this.post<TripDetail>(`/trips/${encodeURIComponent(id)}/cancel`, {}, true);
  }

  async finishTrip(id: string): Promise<TripDetail> {
    return this.post<TripDetail>(`/trips/${encodeURIComponent(id)}/finish`, {}, true);
  }

  async joinTrip(id: string, input: CreateParticipantInput = {}): Promise<TripParticipant> {
    return this.post<TripParticipant>(`/trips/${encodeURIComponent(id)}/participants`, input, true);
  }

  async getParticipation(id: string): Promise<TripParticipant | null> {
    return this.get<TripParticipant | null>(
      `/trips/${encodeURIComponent(id)}/participation`,
      true,
    );
  }

  async cancelParticipation(id: string): Promise<TripParticipant> {
    return this.delete<TripParticipant>(
      `/trips/${encodeURIComponent(id)}/participants/me`,
      true,
    );
  }

  async listParticipants(id: string): Promise<TripParticipant[]> {
    return this.get<TripParticipant[]>(`/trips/${encodeURIComponent(id)}/participants`, true);
  }

  async updateParticipantStatus(
    tripId: string,
    participantId: string,
    status: ParticipantStatus
  ): Promise<TripParticipant> {
    return this.patch<TripParticipant>(
      `/trips/${encodeURIComponent(tripId)}/participants/${encodeURIComponent(participantId)}`,
      { status },
      true
    );
  }

  async listTripLeaders(tripId: string, manage = false): Promise<TripLeader[]> {
    return this.get<TripLeader[]>(`/trips/${encodeURIComponent(tripId)}/leaders`, manage);
  }

  async inviteTripLeader(
    tripId: string,
    input: CreateTripLeaderInput,
  ): Promise<TripLeaderInvitationPreview & { token: string }> {
    return this.post<TripLeaderInvitationPreview & { token: string }>(
      `/trips/${encodeURIComponent(tripId)}/leaders`,
      input,
      true,
    );
  }

  async updateTripLeader(
    tripId: string,
    leaderId: string,
    input: UpdateTripLeaderInput,
  ): Promise<TripLeader> {
    return this.patch<TripLeader>(
      `/trips/${encodeURIComponent(tripId)}/leaders/${encodeURIComponent(leaderId)}`,
      input,
      true,
    );
  }

  async revokeTripLeader(tripId: string, leaderId: string): Promise<TripLeader> {
    return this.post<TripLeader>(
      `/trips/${encodeURIComponent(tripId)}/leaders/${encodeURIComponent(leaderId)}/revoke`,
      {},
      true,
    );
  }

  async listLeadingTrips(): Promise<LeadingTrip[]> {
    return this.get<LeadingTrip[]>("/me/leading", true);
  }

  /** Public organizer page: always anonymous, it never depends on who is looking. */
  async getOrganizerProfile(slug: string): Promise<OrganizerProfile> {
    return this.get<OrganizerProfile>(`/organizers/${encodeURIComponent(slug)}`);
  }

  async getMyOrganizerProfile(): Promise<OrganizerProfile> {
    return this.get<OrganizerProfile>("/organizers/me", true);
  }

  async updateMyOrganizerProfile(input: UpdateOrganizerProfileInput): Promise<OrganizerProfile> {
    return this.patch<OrganizerProfile>("/organizers/me", input, true);
  }

  async listOrganizerContexts(): Promise<{ data: OrganizerContext[] }> {
    return this.get<{ data: OrganizerContext[] }>("/me/organizers", true);
  }

  async createClub(input: CreateClubInput): Promise<OrganizerContext> {
    return this.post<OrganizerContext>("/organizers/clubs", input, true);
  }

  async updateClub(
    id: string,
    input: Omit<Partial<CreateClubInput>, "cityId" | "contactUrl"> & { cityId?: string | null; contactUrl?: string | null; avatarUrl?: string | null },
  ): Promise<OrganizerContext> {
    return this.patch<OrganizerContext>(`/organizers/${encodeURIComponent(id)}`, input, true);
  }

  async setChannelImport(id: string, sourceId: string, enabled: boolean, revision: number) {
    return this.patch<{ enabled: boolean; revision: number }>(
      `/organizers/${encodeURIComponent(id)}/import-channels/${encodeURIComponent(sourceId)}`, { enabled, revision }, true,
    );
  }

  async setClubTripSync(id: string, tripId: string, mode: SourceSyncMode, previous: SourceSyncMode) {
    const path = `/organizers/${encodeURIComponent(id)}/trips/${encodeURIComponent(tripId)}/sync`;
    return this.patch<{ mode: SourceSyncMode }>(path, { mode, previous }, true);
  }

  async getClubImportOverview(id: string): Promise<ClubImportOverview> {
    return this.get<ClubImportOverview>(`/organizers/${encodeURIComponent(id)}/import-overview`, true);
  }

  async listClubTrips(id: string): Promise<TripSummary[]> {
    return this.get<TripSummary[]>(`/organizers/${encodeURIComponent(id)}/trips`, true);
  }

  async listClubMembers(id: string): Promise<ClubMember[]> {
    return this.get<ClubMember[]>(`/organizers/${encodeURIComponent(id)}/members`, true);
  }

  async listClubAudit(id: string, params: { limit?: number; offset?: number } = {}): Promise<ClubAuditEvent[]> {
    const query = new URLSearchParams();
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.offset !== undefined) query.set("offset", String(params.offset));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return this.get<ClubAuditEvent[]>(`/organizers/${encodeURIComponent(id)}/audit${suffix}`, true);
  }

  async pendingClubInvitations(id: string) {
    return this.get<Array<ClubInvitationPreview & { recipient: string }>>(`/organizers/${encodeURIComponent(id)}/invitations`, true);
  }

  async demoteAdmin(id: string, memberId: string) {
    return this.post(`/organizers/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}/demote`, {}, true);
  }

  async createClubInvitation(
    id: string,
    input: ClubInvitationInput,
  ): Promise<ClubInvitationPreview & { token: string }> {
    return this.post<ClubInvitationPreview & { token: string }>(
      `/organizers/${encodeURIComponent(id)}/invitations`,
      input,
      true,
    );
  }

  async previewInvitation(token: string): Promise<InvitationPreview> {
    return this.get<InvitationPreview>(`/invitations/${encodeURIComponent(token)}`);
  }

  async acceptInvitation(token: string): Promise<InvitationPreview> {
    return this.post<InvitationPreview>("/invitations/accept", { token }, true);
  }

  async revokeInvitation(id: string): Promise<InvitationPreview> {
    return this.post<InvitationPreview>(`/invitations/${encodeURIComponent(id)}/revoke`, {}, true);
  }

  async revokeClubMembership(
    organizerId: string,
    membershipId: string,
    revokeFutureLeaderships = false,
  ): Promise<{ id: string; status: "revoked"; revokedAt: string }> {
    return this.post<{ id: string; status: "revoked"; revokedAt: string }>(
      `/organizers/${encodeURIComponent(organizerId)}/members/${encodeURIComponent(membershipId)}/revoke`,
      { revokeFutureLeaderships },
      true,
    );
  }

  async reauthenticate(input: { email: string; code: string }): Promise<{
    reauthToken: string;
    tokenType: "Bearer";
    expiresIn: number;
  }> {
    return this.post<{ reauthToken: string; tokenType: "Bearer"; expiresIn: number }>(
      "/auth/reauthenticate",
      input,
      true,
    );
  }

  async requestOwnershipTransfer(
    id: string,
    input: Omit<ClubInvitationInput, "role"> & {
      previousOwnerRole?: "admin" | "trip_organizer";
      reauthToken: string;
    },
  ): Promise<ClubInvitationPreview & { token: string }> {
    return this.post<ClubInvitationPreview & { token: string }>(
      `/organizers/${encodeURIComponent(id)}/ownership-transfers`,
      input,
      true,
    );
  }

  async archiveClub(id: string, reauthToken: string): Promise<{ id: string; archivedAt: string }> {
    return this.post<{ id: string; archivedAt: string }>(
      `/organizers/${encodeURIComponent(id)}/archive`,
      { reauthToken },
      true,
    );
  }

  async createClaimRequest(organizerId: string, comment?: string): Promise<OrganizerClaimRequest> {
    return this.post<OrganizerClaimRequest>(
      `/organizers/${encodeURIComponent(organizerId)}/claim-requests`,
      { comment },
      true,
    );
  }

  async issueClubCode(id: string) {
    return this.post<{ challenge: { handle: string; chatType: "channel" | "supergroup"; code: string; expiresAt: string } | null }>(
      `/organizers/${encodeURIComponent(id)}/claim-requests/code`, {}, true,
    );
  }

  async verifyClubCode(id: string) {
    return this.post<OrganizerClaimVerification>(`/organizers/${encodeURIComponent(id)}/claim-requests/code/verify`, {}, true);
  }

  async verifyTelegramClaim(organizerId: string, handle?: string): Promise<OrganizerClaimVerification> {
    return this.post<OrganizerClaimVerification>(
      `/organizers/${encodeURIComponent(organizerId)}/claim-requests/telegram/verify`,
      { handle },
      true,
    );
  }

  async listAccessRequests(id: string) {
    return this.get<Array<{ id: string; name: string; comment: string }>>(`/organizers/${encodeURIComponent(id)}/access-requests`, true);
  }

  async decideAccess(id: string, requestId: string, approve: boolean) {
    return this.post<OrganizerClaimRequest>(`/organizers/${encodeURIComponent(id)}/access-requests/${encodeURIComponent(requestId)}/decision`, { approve }, true);
  }

  async requestOrganizerAccess(organizerId: string, comment?: string): Promise<OrganizerClaimRequest> {
    return this.post<OrganizerClaimRequest>(
      `/organizers/${encodeURIComponent(organizerId)}/access-requests`,
      { comment },
      true,
    );
  }

  async listMyClaimRequests(): Promise<OrganizerClaimRequest[]> {
    return this.get<OrganizerClaimRequest[]>("/me/claim-requests", true);
  }

  async cancelClaimRequest(id: string): Promise<OrganizerClaimRequest> {
    return this.post<OrganizerClaimRequest>(`/me/claim-requests/${encodeURIComponent(id)}/cancel`, {}, true);
  }

  async listClaimRequestsForAdmin(status?: ClaimStatus): Promise<AdminOrganizerClaimRequest[]> {
    return this.get<AdminOrganizerClaimRequest[]>(
      `/admin/claim-requests${status ? `?status=${encodeURIComponent(status)}` : ""}`,
      true,
    );
  }

  async approveClaimRequest(id: string, comment: string, reauthToken: string): Promise<OrganizerClaimRequest> {
    return this.post<OrganizerClaimRequest>(`/admin/claim-requests/${encodeURIComponent(id)}/approve`, {
      comment,
      reauthToken,
    }, true);
  }

  async rejectClaimRequest(id: string, comment: string): Promise<OrganizerClaimRequest> {
    return this.post<OrganizerClaimRequest>(`/admin/claim-requests/${encodeURIComponent(id)}/reject`, { comment }, true);
  }

  private async get<TResponse>(path: string, authenticated = false): Promise<TResponse> {
    const response = await this.request(path, { method: "GET" }, authenticated);

    return (await response.json()) as TResponse;
  }

  private async post<TResponse>(
    path: string,
    body: unknown,
    authenticated = false
  ): Promise<TResponse> {
    const response = await this.request(
      path,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
      authenticated
    );

    return (await response.json()) as TResponse;
  }

  private async patch<TResponse>(
    path: string,
    body: unknown,
    authenticated = false
  ): Promise<TResponse> {
    const response = await this.request(
      path,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
      authenticated
    );

    return (await response.json()) as TResponse;
  }

  private async postForm<TResponse>(
    path: string,
    body: FormData,
    authenticated = false,
  ): Promise<TResponse> {
    const response = await this.request(path, { method: "POST", body }, authenticated);

    return (await response.json()) as TResponse;
  }

  private async patchForm<TResponse>(
    path: string,
    body: FormData,
    authenticated = false,
  ): Promise<TResponse> {
    const response = await this.request(path, { method: "PATCH", body }, authenticated);

    return (await response.json()) as TResponse;
  }

  private async delete<TResponse>(
    path: string,
    authenticated = false,
  ): Promise<TResponse> {
    const response = await this.request(path, { method: "DELETE" }, authenticated);

    return (await response.json()) as TResponse;
  }

  private async request(
    path: string,
    init: RequestInit,
    authenticated = false
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");

    if (init.body && !(init.body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
    }

    if (authenticated) {
      if (!this.authToken) {
        throw new Error("BikeTrips API request requires an auth token");
      }

      headers.set("Authorization", `Bearer ${this.authToken}`);
    }

    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!response.ok) {
      const body = await response.json().catch(() => null) as {
        error?: string;
        message?: string | string[];
      } | null;
      const details = Array.isArray(body?.message)
        ? body.message.join("; ")
        : body?.message ?? body?.error;
      throw new ApiClientError(
        details
          ? `BikeTrips API request failed: ${details}`
          : `BikeTrips API request failed: ${response.status} ${response.statusText}`,
        response.status,
      );
    }

    return response;
  }

  private withQuery(path: string, filters: TripFilters): string {
    const query = new URLSearchParams();

    if (filters.city) query.set("city", filters.city);
    if (filters.difficulty) query.set("difficulty", filters.difficulty);
    if (filters.dateFrom) query.set("dateFrom", filters.dateFrom);
    if (filters.dateTo) query.set("dateTo", filters.dateTo);

    const serializedQuery = query.toString();

    return serializedQuery ? `${path}?${serializedQuery}` : path;
  }
}
