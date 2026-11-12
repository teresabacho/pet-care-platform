import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Exclude } from 'class-transformer';
import { User } from '../../auth/entities/user.entity';

/**
 * One-time invite link for a staff account ([L]). The link carries a random 256-bit token; only
 * its SHA-256 is stored (a fast hash is enough for a random secret and lets us look it up).
 * Valid until `expires_at` (STAFF_INVITE_TTL_HOURS, default 24), used at most once.
 */
@Entity('staff_invites')
export class StaffInvite {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => User, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'user_id' })
    user: User;

    @Column({ name: 'user_id', type: 'uuid' })
    userId: string;

    @Exclude()
    @Index({ unique: true })
    @Column({ name: 'token_hash', type: 'varchar', length: 64 })
    tokenHash: string;

    @Column({ name: 'expires_at', type: 'timestamptz' })
    expiresAt: Date;

    @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
    usedAt: Date | null;

    @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
    revokedAt: Date | null;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt: Date;
}
