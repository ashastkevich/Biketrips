import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from "class-validator";
import { organizerBioMaxLength } from "@biketrips/domain";

export class CreateClubDto {
  @IsString()
  @Length(2, 120)
  displayName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(organizerBioMaxLength)
  bio?: string;

  @IsOptional()
  @IsUUID()
  cityId?: string;

  @IsOptional()
  @IsUrl({ require_tld: false })
  @MaxLength(500)
  contactUrl?: string;
}

export class UpdateClubDto {
  @IsOptional()
  @IsString()
  @Length(2, 120)
  displayName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(organizerBioMaxLength)
  bio?: string;

  @IsOptional()
  @IsUUID()
  cityId?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUrl({ require_tld: false })
  @MaxLength(500)
  contactUrl?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUrl({ require_tld: false })
  @MaxLength(500)
  avatarUrl?: string | null;
}

export class CreateClubInvitationDto {
  @IsIn(["admin", "trip_organizer"])
  role!: "admin" | "trip_organizer";

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @Matches(/^@?[A-Za-z0-9_]{5,32}$/)
  telegramUsername?: string;
}

export class AcceptInvitationDto {
  @IsString()
  @Length(40, 128)
  token!: string;
}

export class ReauthenticationDto {
  @IsString()
  @Length(20, 4096)
  reauthToken!: string;
}

export class OwnershipTransferDto extends ReauthenticationDto {
  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @Matches(/^@?[A-Za-z0-9_]{5,32}$/)
  telegramUsername?: string;

  @IsOptional()
  @IsIn(["admin", "trip_organizer"])
  previousOwnerRole?: "admin" | "trip_organizer";
}

export class RevokeMembershipDto {
  @IsOptional()
  @IsBoolean()
  revokeFutureLeaderships?: boolean;
}
