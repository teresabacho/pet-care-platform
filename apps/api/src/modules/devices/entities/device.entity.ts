import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from 'typeorm';
import { DevicePetDto, DeviceProtocol, DeviceType } from '@pet-care/shared';
import { Exclude } from 'class-transformer';
import { User } from '../../auth/entities/user.entity';
import { Pet } from '../../pets/entities/pet.entity';
import { DeviceModel } from './device-model.entity';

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
    // NULL = a free catalog device, pre-configured by an admin and waiting to be claimed ([K2]).
    @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: true })
    @JoinColumn({ name: 'user_id' })
    user: User | null;

    @Column({ name: 'user_id', type: 'uuid', nullable: true })
    userId: string | null;

    // Catalog model; NULL for devices registered before the catalog existed.
    @ManyToOne(() => DeviceModel, { onDelete: 'SET NULL', nullable: true })
    @JoinColumn({ name: 'model_id' })
    catalogModel: DeviceModel | null;

    @Column({ name: 'model_id', type: 'uuid', nullable: true })
    modelId: string | null;

    // bcrypt hash of the one-time claim code printed on the box. Set while the device is free.
    @Exclude()
    @Column({ name: 'claim_code_hash', type: 'varchar', length: 100, nullable: true, select: false })
    claimCodeHash: string | null;

    // When the current owner got the device. Positions before it belong to an earlier owner
    // and are hidden from everyone but the platform CLI. NULL = all history (legacy / --keep-history).
    @Column({ name: 'owned_since', type: 'timestamptz', nullable: true })
    ownedSince: Date | null;

    // Pet that wears the tracker. Always NULL for PHONE.
    @ManyToOne(() => Pet, { onDelete: 'SET NULL', nullable: true })
    @JoinColumn({ name: 'pet_id' })
    pet: Pet | null;

    @Column({ name: 'pet_id', type: 'uuid', nullable: true })
    petId: string | null;

    // Not a column: the pet's name and photo for API responses, set by DevicesService.withPets.
    petSummary?: DevicePetDto | null;

    @Column({ name: 'is_active', default: true })
    isActive: boolean;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;

    @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
    updatedAt: Date;
}
