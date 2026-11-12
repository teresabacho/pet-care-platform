import { CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { User } from '../../auth/entities/user.entity';
import { DeviceEvent } from './device-event.entity';

/** "User has seen this event". No row = unread for that user. */
@Entity('device_event_reads')
export class DeviceEventRead {
    @PrimaryColumn({ name: 'event_id', type: 'uuid' })
    eventId: string;

    @PrimaryColumn({ name: 'user_id', type: 'uuid' })
    userId: string;

    @ManyToOne(() => DeviceEvent, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'event_id' })
    event: DeviceEvent;

    @ManyToOne(() => User, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'user_id' })
    user: User;

    @CreateDateColumn({ name: 'read_at', type: 'timestamptz' })
    readAt: Date;
}
