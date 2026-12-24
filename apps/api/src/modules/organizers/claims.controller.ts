import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  ParseBoolPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";

import { AdminGuard } from "../auth/access.guards.js";
import { JwtAuthGuard } from "../auth/jwt-auth.guard.js";
import {
  ApproveClaimRequestDto,
  ClaimDecisionDto,
  ClaimRequestListQueryDto,
  CreateClaimRequestDto,
  VerifyTelegramClaimDto,
} from "./dto/claim.dto.js";
import type { OrganizerAccessActor } from "./organizer-access.service.js";
import { OrganizerClaimsService } from "./organizer-claims.service.js";

@ApiTags("organizers")
@Controller("organizers")
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class OrganizerClaimsController {
  constructor(@Inject(OrganizerClaimsService) private readonly claims: OrganizerClaimsService) {}

  @Post(":id/claim-requests")
  create(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: CreateClaimRequestDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.claims.create(id, request.user, dto.comment);
  }

  @Post(":id/claim-requests/code")
  issueCode(@Param("id", ParseUUIDPipe) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return this.claims.issueClubCode(id, request.user);
  }

  @Post(":id/claim-requests/code/verify")
  verifyCode(@Param("id", ParseUUIDPipe) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return this.claims.verifyClubCode(id, request.user);
  }

  @Post(":id/claim-requests/telegram/verify")
  verify(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: VerifyTelegramClaimDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.claims.verifyTelegram(id, request.user, dto.handle);
  }

  @Post(":id/access-requests")
  access(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: CreateClaimRequestDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.claims.requestAccess(id, request.user, dto.comment);
  }

  @Get(":id/access-requests")
  pending(@Param("id", new ParseUUIDPipe()) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return this.claims.listAccessRequests(id, request.user);
  }

  @Post(":id/access-requests/:requestId/decision")
  decide(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("requestId", new ParseUUIDPipe()) requestId: string,
    @Body("approve", new ParseBoolPipe()) approve: boolean,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.claims.decideAccess(id, requestId, request.user, approve);
  }

  @Post(":id/telegram/reverify")
  reverify(@Param("id", new ParseUUIDPipe()) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return this.claims.reverifyTelegram(id, request.user);
  }
}

@ApiTags("organizers")
@Controller("me/claim-requests")
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MyClaimRequestsController {
  constructor(@Inject(OrganizerClaimsService) private readonly claims: OrganizerClaimsService) {}

  @Get()
  list(@Req() request: { user: OrganizerAccessActor }) {
    return this.claims.listMine(request.user);
  }

  @Post(":id/cancel")
  cancel(@Param("id", new ParseUUIDPipe()) id: string, @Req() request: { user: OrganizerAccessActor }) {
    return this.claims.cancel(id, request.user);
  }
}

@ApiTags("admin")
@Controller("admin/claim-requests")
@UseGuards(JwtAuthGuard, AdminGuard)
@ApiBearerAuth()
export class AdminClaimRequestsController {
  constructor(@Inject(OrganizerClaimsService) private readonly claims: OrganizerClaimsService) {}

  @Get()
  list(@Query() query: ClaimRequestListQueryDto) {
    return this.claims.listForAdmin(query.status);
  }

  @Post(":id/approve")
  approve(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: ApproveClaimRequestDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.claims.approveManual(id, request.user, dto.comment, dto.reauthToken);
  }

  @Post(":id/reject")
  reject(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: ClaimDecisionDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.claims.reject(id, request.user, dto.comment);
  }
}
