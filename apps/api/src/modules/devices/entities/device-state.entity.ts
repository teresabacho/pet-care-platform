import { Column, Entity, JoinColumn, OneToOne, PrimaryColumn } from 'typeorm';
import { Device } from './device.entity';

/**
 * Technical state of a device, updated by the receiver on every message (heartbeats and
 * command replies too). No coordinates here: this feeds the status / support view.
 */
@Entity('device_states')
export class DeviceState {
    @PrimaryColumn({ name: 'device_id', type: 'uuid' })
    deviceId: string;

    @OneToOne(() => Device, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'device_id' })
    device: Device;

    // Any decoded message from the device.
    @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true })
    lastSeenAt: Date | null;

    // Server time of the last message that stored a new fix.
    @Column({ name: 'last_fix_received_at', type: 'timestamptz', nullable: true })
    lastFixReceivedAt: Date | null;

    // Server time of the last message that had rows but no new fix ("waiting for GPS").
    @Column({ name: 'last_no_fix_at', type: 'timestamptz', nullable: true })
    lastNoFixAt: Date | null;

    @Column({ name: 'battery_voltage', type: 'float', nullable: true })
    batteryVoltage: number | null;

    @Column({ name: 'battery_level', type: 'float', nullable: true })
    batteryLevel: number | null;
}
