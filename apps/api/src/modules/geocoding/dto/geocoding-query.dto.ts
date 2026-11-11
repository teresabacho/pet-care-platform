import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsLatitude, IsLongitude, IsString, MaxLength, MinLength } from 'class-validator';

export class GeocodeSearchQueryDto {
    @ApiProperty({ example: 'Городоцька 15, Львів', description: 'Адреса або її частина' })
    @IsString()
    @MinLength(3)
    @MaxLength(200)
    q: string;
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
