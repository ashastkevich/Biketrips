import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from "@nestjs/swagger";
import {
  IsDateString,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from "class-validator";
import {
  difficultyLevels,
  registrationModes,
  unpavedSurfaceDetails,
  type DifficultyLevel,
  type RegistrationMode,
  type UnpavedSurfaceDetail,
} from "@biketrips/domain";

export class CreateTripDto {
  @ApiProperty()
  @IsString()
  title!: string;

  @ApiProperty()
  @IsString()
  description!: string;

  @ApiProperty({ example: "2026-07-04T18:30:00+03:00" })
  @IsDateString()
  startAt!: string;

  @ApiProperty()
  @IsString()
  startLocationName!: string;

  @ApiPropertyOptional({ minimum: -90, maximum: 90 })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  startLat?: number;

  @ApiPropertyOptional({ minimum: -180, maximum: 180 })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  startLng?: number;

  @ApiProperty()
  @IsNumber()
  @Min(1)
  distanceKm!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  paceMin?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  paceMax?: number;

  @ApiProperty({ enum: difficultyLevels })
  @IsIn(difficultyLevels)
  difficulty!: DifficultyLevel;

  @ApiProperty({ minimum: 0, maximum: 100, example: 70 })
  @IsInt()
  @Min(0)
  @Max(100)
  asphaltPercent!: number;

  @ApiProperty({ minimum: 0, maximum: 100, example: 30 })
  @IsInt()
  @Min(0)
  @Max(100)
  unpavedPercent!: number;

  @ApiPropertyOptional({ enum: unpavedSurfaceDetails, isArray: true })
  @IsOptional()
  @IsArray()
  @IsIn(unpavedSurfaceDetails, { each: true })
  unpavedSurfaceDetails?: UnpavedSurfaceDetail[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  routeDescription?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  equipmentRequirements?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  rules?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 500, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  maxParticipants?: number | null;

  @ApiProperty({ enum: registrationModes, default: "automatic" })
  @IsOptional()
  @IsIn(registrationModes)
  registrationMode?: RegistrationMode;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  coverImage?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  organizerId?: string;

  @ApiProperty()
  @IsString()
  cityId!: string;
}

export class UpdateTripDto extends PartialType(
  OmitType(CreateTripDto, [
    "organizerId",
    "distanceKm",
    "difficulty",
    "asphaltPercent",
    "unpavedPercent",
  ] as const),
) {
  // null means "Не указано", which only imported trips accept (checked in the service).
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  @Min(1)
  distanceKm?: number | null;

  @ApiPropertyOptional({ enum: difficultyLevels, nullable: true })
  @IsOptional()
  @IsIn(difficultyLevels)
  difficulty?: DifficultyLevel | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 100, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  asphaltPercent?: number | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 100, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  unpavedPercent?: number | null;
}

export class TripFiltersDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({ enum: difficultyLevels })
  @IsOptional()
  @IsIn(difficultyLevels)
  difficulty?: DifficultyLevel;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dateTo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  includeDrafts?: string;
}
