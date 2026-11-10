import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class SubscribeDto {
    @ApiProperty({ description: 'ID tracking session' })
    @IsUUID()
    sessionId: string;
}
