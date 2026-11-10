import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from 'typeorm';
import { DeviceProtocol, DeviceType } from '@pet-care/shared';
import { User } from '../../auth/entities/user.entity';
import { Pet } from '../../pets/entities/pet.entity';

/**
 * A physical GPS source: a tracker worn by a pet or a phone carried by a caretaker.
 * Incoming positions (Traccar import today, our own TCP receiver later) are resolved
 * to a Device by (protocol, externalId), so a new model only needs a protocol adapter.
 */
@Entity('devices')
export class Device {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column({ type: 'enum', enum: DeviceType })
    type: DeviceType;

    @Column({ type: 'varchar', length: 32 })
    protocol: DeviceProtocol;

    @Column({ type: 'varchar', length: 100, nullable: true })
    model: string | null;

    // Human label, also used by the import CLI (e.g. "mt710_dog").
    @Column({ type: 'varchar', length: 100 })
    name: string;

    // IMEI (tracker) or Traccar Client identifier (phone). Stored as data only.
    @Column({ name: 'external_id', type: 'varchar', length: 64, unique: true })
    externalId: string;

    // Account responsible for the device: the pet owner (TRACKER) or the caretaker (PHONE).
    @ManyToOne(() => User, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'user_id' })
    user: User;

    @Column({ name: 'user_id' })
    userId: string;

    // Pet that wears the tracker. Always NULL for PHONE.
    @ManyToOne(() => Pet, { onDelete: 'SET NULL', nullable: true })
    @JoinColumn({ name: 'pet_id' })
    pet: Pet | null;

    @Column({ name: 'pet_id', type: 'uuid', nullable: true })
    petId: string | null;

    @Column({ name: 'is_active', default: true })
    isActive: boolean;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;

    @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
    updatedAt: Date;
}
