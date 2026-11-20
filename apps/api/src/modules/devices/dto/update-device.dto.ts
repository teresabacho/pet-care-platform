import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, IsUUID, Length, ValidateIf } from 'class-validator';
import { UpdateDeviceRequest } from '@pet-care/shared';

const trim = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

export class UpdateDeviceDto implements UpdateDeviceRequest {
    @ApiPropertyOptional({ example: 'Mictrack MT710' })
    @IsOptional()
    @IsString()
    @Length(1, 100)
    @Transform(trim)
    model?: string;

    @ApiPropertyOptional({ example: 'mt710_dog' })
    @IsOptional()
    @IsString()
    @Length(1, 100)
    @Transform(trim)
    name?: string;

    @ApiPropertyOptional({ description: 'Тварина, яка носить трекер (лише для TRACKER, лише ваша тварина)' })
    // Not @IsOptional: that would let `null` through, and a tracker always stays on a pet.
    @ValidateIf((_o: unknown, v: unknown) => v !== undefined)
    @IsUUID()
    petId?: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsBoolean()
    isActive?: boolean;
}
