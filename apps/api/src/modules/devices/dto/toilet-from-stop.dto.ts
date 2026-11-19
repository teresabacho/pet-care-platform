import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate } from 'class-validator';

export class ToiletFromStopDto {
    @ApiProperty({
        description: 'Початок обраної зупинки (`startTime` із GET /tracking/segments/:id/stops)',
        example: '2026-11-10T14:32:00.000Z',
    })
    @Type(() => Date)
    @IsDate()
    stopStartTime: Date;
}
