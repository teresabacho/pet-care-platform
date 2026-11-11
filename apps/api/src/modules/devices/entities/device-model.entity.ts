import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { DeviceProtocol, DeviceType } from '@pet-care/shared';

/** A supported device model in the platform catalog (admin-managed, [K2]). */
@Entity('device_models')
export class DeviceModel {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    // e.g. "Mictrack MT710", "Телефон (Traccar Client)".
    @Column({ type: 'varchar', length: 100, unique: true })
    name: string;

    @Column({ type: 'enum', enum: DeviceType })
    type: DeviceType;

    @Column({ type: 'varchar', length: 32 })
    protocol: DeviceProtocol;

    // Inactive models stay on existing devices but no new ones are added.
    @Column({ name: 'is_active', default: true })
    isActive: boolean;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;
}
