import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { sourceSyncModes, type SourceSyncMode } from "@biketrips/domain";
import { IsBoolean, IsIn, IsInt, Min } from "class-validator";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";

import { JwtAuthGuard } from "../auth/jwt-auth.guard.js";
import { serializeTripSummary } from "../trips/trips.serializer.js";
import { ClubsService } from "./clubs.service.js";
import {
  AcceptInvitationDto,
  CreateClubDto,
  CreateClubInvitationDto,
  OwnershipTransferDto,
  ReauthenticationDto,
  RevokeMembershipDto,
  UpdateClubDto,
} from "./dto/club.dto.js";
import type { OrganizerAccessActor } from "./organizer-access.service.js";
import { TripLeadersService } from "./trip-leaders.service.js";

class ChannelImportDto {
  @IsBoolean()
  enabled!: boolean;

  @IsInt()
  @Min(1)
  revision!: number;
}

class SyncModeDto {
  @IsIn(sourceSyncModes)
  mode!: SourceSyncMode;

  @IsIn(sourceSyncModes)
  previous!: SourceSyncMode;
}

@ApiTags("organizers")
@Controller("me")
export class OrganizerContextsController {
  constructor(@Inject(ClubsService) private readonly clubsService: ClubsService) {}

  @Get("organizers")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  list(@Req() request: { user: OrganizerAccessActor }) {
    return this.clubsService.listContexts(request.user);
  }
}

@ApiTags("organizers")
@Controller("organizers")
export class ClubsController {
  constructor(@Inject(ClubsService) private readonly clubsService: ClubsService) {}

  @Post("clubs")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  create(@Body() dto: CreateClubDto, @Req() request: { user: OrganizerAccessActor }) {
    return this.clubsService.createClub(request.user, dto);
  }

  @Patch(":id")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  update(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateClubDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.clubsService.updateClub(id, request.user, dto);
  }

  @Get(":id/import-overview")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  importOverview(@Param("id", new ParseUUIDPipe()) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return this.clubsService.importOverview(id, request.user);
  }

  @Patch(":id/import-channels/:sourceId")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  setChannelImport(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("sourceId", ParseUUIDPipe) sourceId: string,
    @Req() request: { user: OrganizerAccessActor },
    @Body() input: ChannelImportDto,
  ) {
    return this.clubsService.setChannelImport(id, sourceId, request.user, input.enabled, input.revision);
  }

  @Patch(":id/trips/:tripId/sync")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  setSyncMode(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("tripId", ParseUUIDPipe) tripId: string,
    @Req() request: { user: OrganizerAccessActor },
    @Body() input: SyncModeDto,
  ) {
    return this.clubsService.setTripSyncMode(id, tripId, request.user, input.mode, input.previous);
  }

  @Get(":id/trips")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  async trips(@Param("id", new ParseUUIDPipe()) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return (await this.clubsService.listTrips(id, request.user)).map((trip) =>
      serializeTripSummary(trip, { includePendingRevision: true }));
  }

  @Get(":id/members")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  members(@Param("id", new ParseUUIDPipe()) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return this.clubsService.listMembers(id, request.user);
  }

  @Get(":id/audit")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  audit(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Req() request: { user: OrganizerAccessActor },
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
  ) {
    return this.clubsService.listAudit(id, request.user, {
      limit: Number(limit),
      offset: Number(offset),
    });
  }

  @Get(":id/invitations")
  @UseGuards(JwtAuthGuard)
  pending(@Param("id", new ParseUUIDPipe()) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return this.clubsService.pendingInvitations(id, request.user);
  }

  @Post(":id/members/:membershipId/demote")
  @UseGuards(JwtAuthGuard)
  demote(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("membershipId", new ParseUUIDPipe()) membershipId: string,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.clubsService.demoteAdmin(id, membershipId, request.user);
  }

  @Post(":id/invitations")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  invite(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: CreateClubInvitationDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.clubsService.createInvitation(id, request.user, dto);
  }

  @Post(":id/members/:membershipId/revoke")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  revokeMembership(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("membershipId", new ParseUUIDPipe()) membershipId: string,
    @Body() dto: RevokeMembershipDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.clubsService.revokeMembership(
      id,
      membershipId,
      request.user,
      dto.revokeFutureLeaderships ?? false,
    );
  }

  @Post(":id/ownership-transfers")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  transferOwnership(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: OwnershipTransferDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.clubsService.requestOwnershipTransfer(id, request.user, dto);
  }

  @Post(":id/archive")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  archive(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: ReauthenticationDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.clubsService.archive(id, request.user, dto.reauthToken);
  }
}

@ApiTags("organizers")
@Controller("invitations")
export class InvitationsController {
  constructor(@Inject(TripLeadersService) private readonly invitationsService: TripLeadersService) {}

  @Post("accept")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  accept(@Body() dto: AcceptInvitationDto, @Req() request: { user: OrganizerAccessActor }) {
    return this.invitationsService.accept(dto.token, request.user);
  }

  @Post(":id/revoke")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  revoke(@Param("id", new ParseUUIDPipe()) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return this.invitationsService.revokeInvitation(id, request.user);
  }

  @Get(":token")
  preview(@Param("token") token: string) {
    return this.invitationsService.preview(token);
  }
}
