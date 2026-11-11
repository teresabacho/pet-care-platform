import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    ArrayUnique,
    IsArray,
    IsDate,
    IsEnum,
    IsLatitude,
    IsLongitude,
    IsOptional,
    IsString,
    IsUUID,
    MaxLength,
    MinLength,
    ValidateIf,
} from 'class-validator';
import { ServiceType } from '@pet-care/shared';

export class CreateBookingDto {
    @ApiProperty({ description: 'ID виконавця (userId)' })
    @IsUUID()
    caretakerId: string;

    @ApiProperty({ description: 'ID тварини' })
    @IsUUID()
    petId: string;

    @ApiProperty({ enum: ServiceType })
    @IsEnum(ServiceType)
    serviceType: ServiceType;

    @ApiProperty({ description: 'ID обраного ServiceTier' })
    @IsUUID()
    tierId: string;

    @ApiPropertyOptional({
        type: [String],
        description: 'UUID-и обраних ServiceAddon-ів',
        default: [],
    })
    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @IsUUID('4', { each: true })
    addonIds?: string[];

    @ApiProperty({ example: '2026-03-01T10:00:00.000Z' })
    @Type(() => Date)
    @IsDate()
    scheduledStart: Date;

    @ApiProperty({ example: '2026-03-01T11:00:00.000Z' })
    @Type(() => Date)
    @IsDate()
    scheduledEnd: Date;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    notes?: string;

    // Місце надання послуги. Обовʼязкове для всіх послуг, крім BOARDING (тоді — адреса ситера).
    // Клієнт не вводить координати вручну: точку дає карта або геокодер (GET /geocoding/*).
    @ApiPropertyOptional({
        example: 'вулиця Городоцька, 15, Львів',
        description: 'Адреса місця надання послуги (обовʼязкова, крім BOARDING)',
    })
    @ValidateIf((o: CreateBookingDto) => o.serviceType !== ServiceType.BOARDING)
    @IsString()
    @MinLength(3)
    @MaxLength(300)
    address?: string;

    @ApiPropertyOptional({ example: 49.8397, description: 'Широта точки (обовʼязкова, крім BOARDING)' })
    @ValidateIf((o: CreateBookingDto) => o.serviceType !== ServiceType.BOARDING)
    @Type(() => Number)
    @IsLatitude()
    latitude?: number;

    @ApiPropertyOptional({ example: 24.0297, description: 'Довгота точки (обовʼязкова, крім BOARDING)' })
    @ValidateIf((o: CreateBookingDto) => o.serviceType !== ServiceType.BOARDING)
    @Type(() => Number)
    @IsLongitude()
    longitude?: number;
}
