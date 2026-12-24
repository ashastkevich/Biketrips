import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { ManualAttributionInput } from "@biketrips/domain";
import {
  importSourceAttributionModes,
  type ImportSourceInput,
  type ImportSourceAttributionMode,
} from "@biketrips/domain";
import { ImportSettingsService } from "./import-settings.service.js";
import {
  IsIn,
  IsUUID,
  IsInt,
  MaxLength,
  Min,
  Max,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
} from "class-validator";

import { AdminGuard } from "../auth/access.guards.js";
import { JwtAuthGuard } from "../auth/jwt-auth.guard.js";
import { TripImportsService } from "./trip-imports.service.js";

const optionRefPattern = /^((organization|person|contact):\d+|profile:[0-9a-f-]{36})$/;

class ManualAttributionDto implements ManualAttributionInput {
  @IsString()
  version!: string;

  @IsOptional()
  @Matches(optionRefPattern)
  organizerRef?: ManualAttributionInput["organizerRef"];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Matches(optionRefPattern, { each: true })
  leaderRefs?: ManualAttributionInput["leaderRefs"];

  @IsOptional()
  @Matches(optionRefPattern)
  primaryLeaderRef?: ManualAttributionInput["primaryLeaderRef"];

  @IsOptional()
  @IsString()
  registrationUrl?: string | null;
}

class SourceInput implements ImportSourceInput {
  @IsString() @MaxLength(100) handle!: string;
  @IsString() @MaxLength(120) title!: string;
  @IsUUID() cityId!: string;
  @IsIn(importSourceAttributionModes) attributionMode!: ImportSourceAttributionMode;
  @IsOptional() @IsUUID() defaultOrganizerId!: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(10080) intervalMinutes!: number | null;
  @IsBoolean() enabled!: boolean;
  @IsOptional() @IsString() version?: string;
}

class PreviewInput {
  @IsString() @MaxLength(100) handle!: string;
  @IsBoolean() extract!: boolean;
}

@ApiTags("admin")
@Controller("admin/imports")
@UseGuards(JwtAuthGuard, AdminGuard)
@ApiBearerAuth()
export class TripImportsController {
  constructor(
    @Inject(TripImportsService) private readonly tripImportsService: TripImportsService,
    @Inject(ImportSettingsService) private readonly settings: ImportSettingsService
  ) {}

  @Get("options")
  options() {
    return this.settings.options();
  }

  @Post("preview")
  preview(@Body() input: PreviewInput) {
    return this.settings.preview(input.handle, input.extract);
  }

  @Post()
  add(@Body() input: SourceInput, @Req() request: { user: { id: string } }) {
    return this.settings.save(input, request.user.id);
  }

  @Post(":id/settings")
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: SourceInput,
    @Req() request: { user: { id: string } }
  ) {
    return this.settings.save(input, request.user.id, id, input.version);
  }

  @Get()
  listSources() {
    return this.tripImportsService.listSources();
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

  @Get("duplicates")
  duplicates() {
    return this.tripImportsService.listDuplicates();
  }

  @Post(":id/duplicate")
  decide(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { version: string; decision: string },
    @Req() request: { user: { id: string } }
  ) {
    return this.tripImportsService.decideDuplicate(id, body.version, body.decision, request.user.id);
  }

  @Post(":id/attribution")
  reviewAttribution(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { organizerId: string | null },
    @Req() request: { user: { id: string } }
  ) {
    return this.tripImportsService.reviewAttribution(id, body.organizerId ?? null, request.user.id);
  }

  /** Corrects organizer, leaders and the sign-up link from the moderation queue. */
  @Post(":id/attribution/manual")
  applyManualAttribution(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: ManualAttributionDto,
    @Req() request: { user: { id: string } }
  ) {
    return this.tripImportsService.applyManualAttribution(id, body, request.user.id);
  }
}

class ReviewSourceDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  groups?: string[];

  @IsBoolean()
  apply!: boolean;

  @Matches(/^[0-9a-f]{64}$/)
  version!: string;
}

@ApiTags("trips")
@Controller("trips")
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class TripSourceRevisionController {
  constructor(@Inject(TripImportsService) private readonly tripImportsService: TripImportsService) {}

  @Get(":id/source-sync/review")
  previewSourceRevision(
    @Param("id", ParseUUIDPipe) id: string,
    @Req() request: { user: { id: string; role: "user" | "admin" } }
  ) {
    return this.tripImportsService.previewSourceRevision(id, request.user);
  }

  @Post(":id/source-sync/review")
  reviewSourceRevision(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: ReviewSourceDto,
    @Req() request: { user: { id: string; role: "user" | "admin" } }
  ) {
    return this.tripImportsService.reviewSourceRevision(id, body.apply, request.user, body.version, body.groups);
  }
}
