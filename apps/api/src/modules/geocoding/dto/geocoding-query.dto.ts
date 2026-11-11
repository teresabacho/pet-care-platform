import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsLatitude, IsLongitude, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import type { GeocodeSearchType } from '../geocoding.service';

export class GeocodeSearchQueryDto {
    @ApiProperty({ example: 'Городоцька 15, Львів', description: 'Адреса або її частина' })
    @IsString()
    @MinLength(2)
    @MaxLength(200)
    q: string;

    @ApiPropertyOptional({ enum: ['address', 'city'], default: 'address', description: 'city — лише населені пункти' })
    @IsOptional()
    @IsIn(['address', 'city'])
    type?: GeocodeSearchType;

    @ApiPropertyOptional({ example: 'ua,pl,hu', description: 'Коди країн через кому (за замовчуванням — з конфігурації)' })
    @IsOptional()
    @Matches(/^[a-zA-Z]{2}(,[a-zA-Z]{2}){0,9}$/)
    countries?: string;
}

export class ReverseGeocodeQueryDto {
    @ApiProperty({ example: 49.8397 })
    @Type(() => Number)
    @IsLatitude()
    lat: number;

    @ApiProperty({ example: 24.0297 })
    @Type(() => Number)
    @IsLongitude()
    lng: number;
}
