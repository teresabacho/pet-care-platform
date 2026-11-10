import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsLatitude, IsLongitude, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateToiletEventDto {
    @ApiPropertyOptional({ description: 'Час події (за замовчуванням — зараз)', example: '2026-11-10T14:32:00Z' })
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    occurredAt?: Date;

    @ApiPropertyOptional({ description: 'Остання відома широта; якщо немає — береться найближча точка треку' })
    @IsOptional()
    @IsLatitude()
    latitude?: number;

    @ApiPropertyOptional({ description: 'Остання відома довгота' })
    @IsOptional()
    @IsLongitude()
    longitude?: number;

    @ApiPropertyOptional({ example: 'пісяв', maxLength: 500 })
    @IsOptional()
    @IsString()
    @MaxLength(500)
    note?: string;
}
