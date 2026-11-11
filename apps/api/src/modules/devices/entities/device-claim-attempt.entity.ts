import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { User } from '../../auth/entities/user.entity';

/** A failed claim (wrong number or code). Used only to rate-limit guessing. */
@Entity('device_claim_attempts')
@Index(['userId', 'createdAt'])
@Index(['deviceId', 'createdAt'])
export class DeviceClaimAttempt {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => User, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'user_id' })
    user: User;

    @Column({ name: 'user_id', type: 'uuid' })
    userId: string;

    // The device the number pointed to, if any (unknown numbers leave it NULL). No FK: the
    // counter must survive the device being deleted and re-added.
    @Column({ name: 'device_id', type: 'uuid', nullable: true })
    deviceId: string | null;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;
}
