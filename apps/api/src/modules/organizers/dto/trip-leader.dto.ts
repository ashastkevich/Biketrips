import { IsBoolean, IsOptional, IsUUID, Matches } from "class-validator";

export class CreateTripLeaderDto {
  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @Matches(/^@?[A-Za-z0-9_]{5,32}$/)
  telegramUsername?: string;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;

  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;

  @IsOptional()
  @IsBoolean()
  canManage?: boolean;
}

export class UpdateTripLeaderDto {
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;

  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;

  @IsOptional()
  @IsBoolean()
  canManage?: boolean;
}
