import { Body, Controller, Inject, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsString } from "class-validator";

import { JwtAuthGuard } from "../auth/jwt-auth.guard.js";
import type { OrganizerAccessActor } from "./organizer-access.service.js";
import { OrganizerMergesService } from "./organizer-merges.service.js";

class MergeOrganizerDto {
  @IsString()
  reauthToken!: string;
}

@ApiTags("admin")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("admin/organizers")
export class OrganizerMergesController {
  constructor(@Inject(OrganizerMergesService) private readonly merges: OrganizerMergesService) {}

  @Post(":id/merge/:targetId")
  merge(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("targetId", new ParseUUIDPipe()) targetId: string,
    @Body() dto: MergeOrganizerDto,
    @Req() request: { user: OrganizerAccessActor },
  ) {
    return this.merges.merge(id, targetId, request.user, dto.reauthToken);
  }
}
