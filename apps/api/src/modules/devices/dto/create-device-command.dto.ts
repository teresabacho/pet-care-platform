import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { CreateDeviceCommandRequest, DeviceCommandType } from '@pet-care/shared';

export class CreateDeviceCommandDto implements CreateDeviceCommandRequest {
    @ApiProperty({ enum: DeviceCommandType, example: DeviceCommandType.START_WALK })
    @IsEnum(DeviceCommandType)
    type: DeviceCommandType;

    @ApiPropertyOptional({ description: 'Лише для CUSTOM (адміністратор): текст команди', example: 'RCONF,1' })
    @IsOptional()
    @IsString()
    @MaxLength(100)
    text?: string;
}
