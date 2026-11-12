import { TrackPointSource } from '@pet-care/shared';
import { Column, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { WalkSegmentStatus } from '@pet-care/shared';
import { TrackingSession } from './tracking-session.entity';

@Entity('walk_segments')
export class WalkSegment {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => TrackingSession, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'session_id' })
    session: TrackingSession;

    @Column({ name: 'session_id' })
    sessionId: string;

    @Column({
        type: 'enum',
        enum: WalkSegmentStatus,
        default: WalkSegmentStatus.ACTIVE,
    })
    status: WalkSegmentStatus;

    @Column({ name: 'started_at', type: 'timestamptz' })
    startedAt: Date;

    @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
    endedAt: Date | null;

    // Computed via PostGIS ST_Length on segment completion — the line of `mainSource` only
    // (two devices on one walk must not add up their lengths).
    @Column({ name: 'distance_meters', type: 'float', nullable: true })
    distanceMeters: number | null;

    // Source whose line counts as the walk (pickMainSource: tracker > phone > browser). Set on completion.
    @Column({ name: 'main_source', type: 'varchar', length: 16, nullable: true })
    mainSource: TrackPointSource | null;

    // Length of every source's line in meters, e.g. { TRACKER: 1520.4, PHONE: 1611.0 }. Set on completion.
    @Column({ name: 'distance_by_source', type: 'jsonb', nullable: true })
    distanceBySource: Partial<Record<TrackPointSource, number>> | null;
}
