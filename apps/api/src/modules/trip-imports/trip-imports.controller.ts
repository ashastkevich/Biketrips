import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";

import { AdminGuard } from "../auth/access.guards.js";
import { JwtAuthGuard } from "../auth/jwt-auth.guard.js";
import { TripImportsService } from "./trip-imports.service.js";

@ApiTags("admin")
@Controller("admin/imports")
@UseGuards(JwtAuthGuard, AdminGuard)
@ApiBearerAuth()
export class TripImportsController {
  constructor(@Inject(TripImportsService) private readonly tripImportsService: TripImportsService) {}

  @Get()
  listSources() {
    return this.tripImportsService.listSources();
  }

  @Get(":sourceId/attributions")
  listAttributions(@Param("sourceId", ParseUUIDPipe) sourceId: string) {
    return this.tripImportsService.listAttributions(sourceId);
  }

  /** Runs one source right away, regardless of TRIP_IMPORT_ENABLED. */
  @Post(":id/run")
  run(@Param("id", ParseUUIDPipe) id: string) {
    return this.tripImportsService.runSourceById(id);
  }
}

@ApiTags("admin")
@Controller("admin/imported-posts")
@UseGuards(JwtAuthGuard, AdminGuard)
@ApiBearerAuth()
export class ImportedPostAttributionController {
  constructor(@Inject(TripImportsService) private readonly tripImportsService: TripImportsService) {}

  @Post(":id/attribution")
  reviewAttribution(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { organizerId: string | null },
    @Req() request: { user: { id: string } },
  ) {
    return this.tripImportsService.reviewAttribution(id, body.organizerId ?? null, request.user.id);
  }
}

@ApiTags("trips")
@Controller("trips")
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class TripSourceRevisionController {
  constructor(@Inject(TripImportsService) private readonly tripImportsService: TripImportsService) {}

  @Post(":id/source-sync/review")
  reviewSourceRevision(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { apply: boolean },
    @Req() request: { user: { id: string; role: "user" | "admin" } },
  ) {
    return this.tripImportsService.reviewSourceRevision(id, body.apply === true, request.user);
  }
}
