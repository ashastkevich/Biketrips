import { IsIn, IsOptional, IsString, Length, Matches, MaxLength } from "class-validator";
import { claimStatuses, type ClaimStatus } from "@biketrips/domain";

export class CreateClaimRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}

export class VerifyTelegramClaimDto {
  @IsOptional()
  @Matches(/^@?[A-Za-z][A-Za-z0-9_]{3,31}$/)
  handle?: string;
}

export class ClaimDecisionDto {
  @IsString()
  @Length(1, 2000)
  comment!: string;
}

export class ApproveClaimRequestDto extends ClaimDecisionDto {
  @IsString()
  @Length(20, 4096)
  reauthToken!: string;
}

export class ClaimRequestListQueryDto {
  @IsOptional()
  @IsIn(claimStatuses)
  status?: ClaimStatus;
}
