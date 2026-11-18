import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDate, IsEmail, IsEnum, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import {
    CreateDeviceModelRequest,
    CreateFreeDeviceRequest,
    CreateSupportGrantRequest,
    DeviceProtocol,
    DeviceType,
    TransferDeviceRequest,
    UpdateDeviceModelRequest,
} from '@pet-care/shared';
import { MAX_SUPPORT_GRANT_HOURS } from '../access/device-support.service';
import { TRACK_MAX_POINTS_LIMIT } from '../access/device-track.service';

const trim = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

export class CreateSupportGrantDto implements CreateSupportGrantRequest {
    @ApiPropertyOptional({ example: 24, minimum: 1, maximum: MAX_SUPPORT_GRANT_HOURS, description: 'За замовчуванням 24 год' })
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(MAX_SUPPORT_GRANT_HOURS)
    hours?: number;
}

export class TrackQueryDto {
    @ApiProperty({ example: '2026-11-10T22:00:00.000Z', description: 'Початок діапазону (ISO)' })
    @Type(() => Date)
    @IsDate()
    from: Date;

    @ApiProperty({ example: '2026-11-11T22:00:00.000Z', description: 'Кінець діапазону (ISO), не більше 7 діб від початку' })
    @Type(() => Date)
    @IsDate()
    to: Date;

    @ApiPropertyOptional({ example: 2000, minimum: 10, maximum: TRACK_MAX_POINTS_LIMIT, description: 'Максимум точок у відповіді' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(10)
    @Max(TRACK_MAX_POINTS_LIMIT)
    maxPoints?: number;
}

export class WalkAnalysisQueryDto {
    @ApiProperty({ example: '2026-11-10T22:00:00.000Z', description: 'Початок діапазону (ISO)' })
    @Type(() => Date)
    @IsDate()
    from: Date;

    @ApiProperty({ example: '2026-11-11T22:00:00.000Z', description: 'Кінець діапазону (ISO), не більше 26 год від початку' })
    @Type(() => Date)
    @IsDate()
    to: Date;

    @ApiPropertyOptional({ example: 10, minimum: 3, maximum: 50, description: 'Радіус зупинки, м (за замовчуванням 10)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(3)
    @Max(50)
    epsM?: number;

    @ApiPropertyOptional({ example: 30, minimum: 10, maximum: 600, description: 'Мінімальна тривалість зупинки, с (за замовчуванням 30)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(10)
    @Max(600)
    minStopS?: number;
}

export class CreateDeviceModelDto implements CreateDeviceModelRequest {
    @ApiProperty({ example: 'Mictrack MT710' })
    @IsString()
    @Length(1, 100)
    @Transform(trim)
    name: string;

    @ApiProperty({ enum: DeviceType })
    @IsEnum(DeviceType)
    type: DeviceType;

    @ApiProperty({ enum: DeviceProtocol })
    @IsEnum(DeviceProtocol)
    protocol: DeviceProtocol;
}

export class UpdateDeviceModelDto implements UpdateDeviceModelRequest {
    @ApiPropertyOptional({ example: 'Mictrack MT710' })
    @IsOptional()
    @IsString()
    @Length(1, 100)
    @Transform(trim)
    name?: string;

    @ApiPropertyOptional({ enum: DeviceType, description: 'Лише поки модель не використовує жоден пристрій' })
    @IsOptional()
    @IsEnum(DeviceType)
    type?: DeviceType;

    @ApiPropertyOptional({ enum: DeviceProtocol, description: 'Лише поки модель не використовує жоден пристрій' })
    @IsOptional()
    @IsEnum(DeviceProtocol)
    protocol?: DeviceProtocol;

    @ApiPropertyOptional({ description: 'false — модель більше не підтримується (нові пристрої не додаються)' })
    @IsOptional()
    @IsBoolean()
    isActive?: boolean;
}

export class CreateFreeDeviceDto implements CreateFreeDeviceRequest {
    @ApiProperty({ description: 'Модель з каталогу' })
    @IsUUID()
    modelId: string;

    @ApiProperty({ example: '000000000000000', description: 'IMEI / ідентифікатор (вже налаштованого пристрою)' })
    @IsString()
    @Length(4, 64)
    @Matches(/^[A-Za-z0-9._-]+$/, { message: 'externalId може містити лише латинські літери, цифри, «.», «_», «-»' })
    @Transform(trim)
    externalId: string;

    @ApiPropertyOptional({ example: 'MT710 №12' })
    @IsOptional()
    @IsString()
    @Length(1, 100)
    @Transform(trim)
    name?: string;
}

export class TransferDeviceDto implements TransferDeviceRequest {
    @ApiProperty({ example: 'owner@example.com', description: 'Пошта нового власника' })
    @IsEmail()
    email: string;

    @ApiPropertyOptional({ description: 'Залишити новому власнику точки, записані до передачі' })
    @IsOptional()
    @IsBoolean()
    keepHistory?: boolean;
}
