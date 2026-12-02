import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsArray,
  ArrayMaxSize,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { Type } from "class-transformer";

export class LoginDto {
  @ApiProperty() @IsString() @MaxLength(80) username!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(256) password!: string;
}
export class SubmitBidDto {
  @ApiProperty() @IsBoolean() @IsIn([true]) confirmed!: boolean;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) version!: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) revision?: number;
}
export class SaveBidDraftDto {
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) version!: string;
  @ApiProperty() @IsInt() @Min(0) revision!: number;
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(50000)
  payloadJson!: string;
  @ApiProperty() @IsBoolean() @IsIn([true]) reviewed!: boolean;
}
export class CookieDto {
  @ApiProperty({ description: "JSON export cookie, tidak dicatat pada log." })
  @IsString()
  @MinLength(2)
  @MaxLength(100000)
  cookieJson!: string;
}
export class RequestOtpDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
}
export class VerifyOtpDto extends RequestOtpDto {
  @ApiProperty() @Matches(/^\d{6}$/) code!: string;
}
export class SettingsDto {
  @ApiProperty() @IsInt() @Min(60) @Max(3600) intervalSeconds!: number;
  @ApiProperty() @Matches(/^[1-9]\d{7,14}$/) phone!: string;
  @ApiProperty()
  @IsUrl({
    require_tld: false,
    require_protocol: true,
    protocols: ["https", "http"],
  })
  gowaUrl!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) gowaUsername!: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(256)
  gowaPassword?: string;
  @ApiProperty() @Matches(/^[a-zA-Z0-9._-]{1,80}$/) deviceId!: string;
  @ApiProperty() @IsBoolean() authAlerts!: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() autoBid?: boolean;
}
export class PageDto {
  @ApiPropertyOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit =
    15;
}
export class BidsQueryDto extends PageDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  focusProject?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  projectPage?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  applicationPage?: number;
  @ApiPropertyOptional() @IsIn(["all", "available", "archive"]) projectFilter =
    "all";
  @ApiPropertyOptional()
  @IsIn([
    "all",
    "confirmed",
    "selected",
    "rejected",
    "applied",
    "failed",
    "unknown",
    "processing",
  ])
  applicationFilter = "all";
}
export class LogQueryDto extends PageDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsIn(["ACTIVITY", "REQUEST", "NOTIFICATION"])
  category?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsIn(["INFO", "SUCCESS", "WARNING", "ERROR"])
  level?: string;
}

export class ChatTextDto {
  @IsOptional() @IsString() @MaxLength(4000) body?: string;
  @IsOptional() @IsInt() @Min(1) reply_to_id?: number;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @MaxLength(6000, { each: true })
  files?: string[];
}
export class UploadMetaDto {
  @IsString() @Matches(/^[^\x00-\x1f/\\]{1,255}$/u) filename!: string;
  @IsString() @Matches(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i) mime_type!: string;
  @IsInt() @Min(1) @Max(104857600) size!: number;
}
export class TicketDto {
  @IsString() @MinLength(1) @MaxLength(6000) ticket!: string;
}
export class ChatEditDto {
  @IsString() @Matches(/\S/) @MaxLength(4000) body!: string;
}
export class ChatReactDto {
  @IsString() @MinLength(1) @MaxLength(32) emoji!: string;
}
export class ChatSearchDto {
  @IsString() @Matches(/\S/) @MaxLength(200) q!: string;
}
export class SocketDto {
  @Matches(/^\d{1,20}\.\d{1,20}$/) socketId!: string;
}
export class ChatPageDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;
}

export class ChatDownloadDto {
  @IsString() @MaxLength(8192) url!: string;
}

export class RoomProgressDto {
  @IsInt() @Min(0) @Max(100) progress!: number;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
