import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
    ArrayMaxSize,
    IsArray,
    IsBoolean,
    IsDate,
    IsEnum,
    IsIn,
    IsInt,
    IsOptional,
    IsString,
    IsUUID,
    Length,
    Max,
    MaxLength,
    Min,
    MinLength,
} from 'class-validator';
import { AcceptStaffInviteRequest, AdminDeviceScope } from '@pet-care/shared';
import { CreateDeviceDto } from '../../devices/dto/create-device.dto';
import { TRACK_MAX_POINTS_LIMIT } from '../../devices/access/device-track.service';

// Reads the raw query string: implicit conversion (main.ts) would make "false" truthy.
const toBool = ({ obj, key }: { obj: Record<string, unknown>; key: string }): unknown => {
    const raw = obj[key];
    return raw === 'true' || raw === '1' || raw === true ? true : raw === 'false' || raw === '0' || raw === false ? false : raw;
};

export class AcceptInviteDto implements AcceptStaffInviteRequest {
    // Same rule as sign-up (RegisterDto).
    @ApiProperty({ minLength: 6, maxLength: 72 })
    @IsString()
    @MinLength(6)
    @MaxLength(72)
    password: string;
}

export class InviteTokenParam {
    @ApiProperty()
    @IsString()
    @Length(20, 100)
    token: string;
}

export class AdminDevicesQueryDto {
    @ApiPropertyOptional({ enum: AdminDeviceScope, default: AdminDeviceScope.OWN })
    @IsOptional()
    @IsEnum(AdminDeviceScope)
    scope?: AdminDeviceScope;
}

/** Research / test device of the staff account itself: no pet. */
export class CreateAdminDeviceDto extends OmitType(CreateDeviceDto, ['petId'] as const) {}

export class AdminRangeQueryDto {
    @ApiProperty({ example: '2026-11-10T22:00:00.000Z' })
    @Type(() => Date)
    @IsDate()
    from: Date;

    @ApiProperty({ example: '2026-11-11T22:00:00.000Z', description: 'Не більше 92 діб від початку' })
    @Type(() => Date)
    @IsDate()
    to: Date;
}

export class AdminTrackQueryDto extends AdminRangeQueryDto {
    @ApiPropertyOptional({ example: 5000, minimum: 10, maximum: TRACK_MAX_POINTS_LIMIT })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(10)
    @Max(TRACK_MAX_POINTS_LIMIT)
    maxPoints?: number;
}

export class AdminPositionsQueryDto extends AdminRangeQueryDto {
    @ApiPropertyOptional({ default: 1, minimum: 1 })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    page?: number;

    @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 500 })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(500)
    pageSize?: number;
}

export class AdminEventsQueryDto {
    @ApiPropertyOptional({ enum: ['own', 'all'], default: 'own' })
    @IsOptional()
    @IsIn(['own', 'all'])
    scope?: 'own' | 'all';

    @ApiPropertyOptional({ default: false })
    @IsOptional()
    @Transform(toBool)
    @IsBoolean()
    unreadOnly?: boolean;

    @ApiPropertyOptional({ default: 100, maximum: 500 })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(500)
    limit?: number;

    @ApiPropertyOptional({ description: 'Лише події цього пристрою' })
    @IsOptional()
    @IsUUID()
    deviceId?: string;
}

export class MarkEventsReadDto {
    @ApiPropertyOptional({ type: [String], description: 'Без ids — усі події «моїх» пристроїв' })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(500)
    @IsUUID('4', { each: true })
    ids?: string[];

    @ApiPropertyOptional({ enum: ['own', 'all'], default: 'own' })
    @IsOptional()
    @IsIn(['own', 'all'])
    scope?: 'own' | 'all';
}

export class AdminUsersQueryDto {
    @ApiPropertyOptional({ description: 'Пошук за e-mail або ім’ям' })
    @IsOptional()
    @IsString()
    @MaxLength(100)
    search?: string;

    @ApiPropertyOptional({ default: 1 })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    page?: number;

    @ApiPropertyOptional({ default: 25, maximum: 100 })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100)
    pageSize?: number;
}
