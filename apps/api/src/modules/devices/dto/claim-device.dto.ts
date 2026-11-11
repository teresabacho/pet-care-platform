import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { ClaimDeviceRequest } from '@pet-care/shared';

const trim = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

export class ClaimDeviceDto implements ClaimDeviceRequest {
    @ApiProperty({ example: '000000000000000', description: 'Номер з наклейки (IMEI трекера)' })
    @IsString()
    @Length(4, 64)
    @Matches(/^[A-Za-z0-9._-]+$/, { message: 'Номер може містити лише латинські літери, цифри, «.», «_», «-»' })
    @Transform(trim)
    externalId: string;

    @ApiProperty({ example: 'ABCD-EFGH', description: 'Одноразовий код з коробки / QR (8 символів)' })
    @IsString()
    @Length(8, 12)
    @Transform(trim)
    claimCode: string;

    @ApiProperty({ description: 'Ваша тварина, яка носитиме трекер' })
    @IsUUID()
    petId: string;

    @ApiPropertyOptional({ example: 'Трекер Рекса' })
    @IsOptional()
    @IsString()
    @Length(1, 100)
    @Transform(trim)
    name?: string;
}
