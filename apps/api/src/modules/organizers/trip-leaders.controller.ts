import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";

import { JwtAuthGuard, OptionalJwtAuthGuard } from "../auth/jwt-auth.guard.js";
import { CreateTripLeaderDto, UpdateTripLeaderDto } from "./dto/trip-leader.dto.js";
import type { OrganizerAccessActor } from "./organizer-access.service.js";
import { TripLeadersService } from "./trip-leaders.service.js";

@ApiTags("trips")
@Controller("trips")
export class TripLeadersController {
  constructor(@Inject(TripLeadersService) private readonly leadersService: TripLeadersService) {}

  @Get(":id/leaders")
  @UseGuards(OptionalJwtAuthGuard)
  list(
    @Param("id", new ParseUUIDPipe()) tripId: string,
    @Req() request: { user: OrganizerAccessActor | null },
  ) {
    return this.leadersService.list(tripId, request.user);
  }

  @Post(":id/leaders")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  invite(
    @Param("id", new ParseUUIDPipe()) tripId: string,
    @Body() dto: CreateTripLeaderDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.leadersService.invite(tripId, request.user, dto);
  }

  @Patch(":id/leaders/:leaderId")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  update(
    @Param("id", new ParseUUIDPipe()) tripId: string,
    @Param("leaderId", new ParseUUIDPipe()) leaderId: string,
    @Body() dto: UpdateTripLeaderDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.leadersService.update(tripId, leaderId, request.user, dto);
  }

  @Post(":id/leaders/:leaderId/revoke")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  revoke(
    @Param("id", new ParseUUIDPipe()) tripId: string,
    @Param("leaderId", new ParseUUIDPipe()) leaderId: string,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.leadersService.revoke(tripId, leaderId, request.user);
  }
}

@ApiTags("trips")
@Controller("me")
export class LeadingController {
  constructor(@Inject(TripLeadersService) private readonly leadersService: TripLeadersService) {}

  @Get("leading")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  listMine(@Req() request: { user: OrganizerAccessActor }) {
    return this.leadersService.listMine(request.user);
  }
}
