import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity';
import { CaretakerProfile } from './entities/caretaker-profile.entity';
import { UpdateUserDto } from './dto/update-user.dto';
import { CreateCaretakerProfileDto } from './dto/create-caretaker-profile.dto';
import { UpdateCaretakerProfileDto } from './dto/update-caretaker-profile.dto';
import { CONTACT_BOOKING_STATUSES } from './public-profile.mapper';

@Injectable()
export class UsersRepository {
    constructor(
        @InjectRepository(User)
        private readonly userRepo: Repository<User>,
        @InjectRepository(CaretakerProfile)
        private readonly caretakerProfileRepo: Repository<CaretakerProfile>,
    ) {}

    findUserById(id: string): Promise<User | null> {
        return this.userRepo.findOne({
            where: { id },
            relations: ['caretakerProfile'],
        });
    }

    /**
     * True when the two users are owner and caretaker of a booking the caretaker has accepted
     * and that is not cancelled (CONFIRMED … COMPLETED): then they may see each other's contacts.
     */
    async haveAcceptedBooking(userA: string, userB: string): Promise<boolean> {
        const rows: unknown[] = await this.userRepo.query(
            `SELECT 1 FROM bookings
              WHERE ((owner_id = $1 AND caretaker_id = $2) OR (owner_id = $2 AND caretaker_id = $1))
                AND status = ANY($3)
              LIMIT 1`,
            [userA, userB, CONTACT_BOOKING_STATUSES],
        );
        return rows.length > 0;
    }

    async updateUser(id: string, dto: UpdateUserDto): Promise<User> {
        await this.userRepo.update(id, dto);
        return this.userRepo.findOne({
            where: { id },
            relations: ['caretakerProfile'],
        }) as Promise<User>;
    }

    setAvatarUrl(id: string, avatarUrl: string | null): Promise<void> {
        return this.userRepo
            .update(id, { avatarUrl: avatarUrl as string })
            .then(() => undefined);
    }

    findCaretakerProfileByUserId(userId: string): Promise<CaretakerProfile | null> {
        return this.caretakerProfileRepo.findOne({ where: { userId } });
    }

    createCaretakerProfile(userId: string, dto: CreateCaretakerProfileDto): Promise<CaretakerProfile> {
        const profile = this.caretakerProfileRepo.create({ userId, ...dto });
        return this.caretakerProfileRepo.save(profile);
    }

    async updateCaretakerProfile(userId: string, dto: UpdateCaretakerProfileDto): Promise<CaretakerProfile> {
        await this.caretakerProfileRepo.update({ userId }, dto);
        return this.caretakerProfileRepo.findOne({ where: { userId } }) as Promise<CaretakerProfile>;
    }

    async touchAvailabilityUpdatedAt(profileId: string): Promise<void> {
        await this.caretakerProfileRepo.update({ id: profileId }, {
            availabilityUpdatedAt: new Date(),
        });
    }
}
