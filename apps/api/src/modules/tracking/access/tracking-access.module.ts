import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TrackingSession } from '../entities/tracking-session.entity';
import { WalkSegment } from '../entities/walk-segment.entity';
import { TrackingAccessService } from './tracking-access.service';

@Module({
    imports: [TypeOrmModule.forFeature([TrackingSession, WalkSegment])],
    providers: [TrackingAccessService],
    exports: [TrackingAccessService],
})
export class TrackingAccessModule {}
