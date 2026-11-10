import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { CreateDeviceRequest, DeviceProtocol, DeviceType } from '@pet-care/shared';

const trim = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

export class CreateDeviceDto implements CreateDeviceRequest {
    @ApiProperty({ enum: DeviceType, example: DeviceType.TRACKER })
    @IsEnum(DeviceType)
    type: DeviceType;

    @ApiProperty({ enum: DeviceProtocol, example: DeviceProtocol.TLT2H })
    @IsEnum(DeviceProtocol)
    protocol: DeviceProtocol;

    @ApiPropertyOptional({ example: 'Mictrack MT710' })
    @IsOptional()
    @IsString()
    @Length(1, 100)
    @Transform(trim)
    model?: string;

    @ApiProperty({ example: 'mt710_dog', description: 'Назва пристрою (для списку та імпорту)' })
    @IsString()
    @Length(1, 100)
    @Transform(trim)
    name: string;

    @ApiProperty({
        example: '000000000000000',
        description: 'IMEI трекера або Device identifier з Traccar Client',
    })
    @IsString()
    @Length(4, 64)
    @Matches(/^[A-Za-z0-9._-]+$/, { message: 'externalId може містити лише латинські літери, цифри, «.», «_», «-»' })
    @Transform(trim)
    externalId: string;

    @ApiPropertyOptional({ description: 'Тварина, яка носить трекер (лише для TRACKER)' })
    @IsOptional()
    @IsUUID()
    petId?: string;
}
