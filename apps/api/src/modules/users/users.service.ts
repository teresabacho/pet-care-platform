import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { isMemberAccount } from '../auth/account';
import { UsersRepository } from './users.repository';
import { UpdateUserDto } from './dto/update-user.dto';
import { CreateCaretakerProfileDto } from './dto/create-caretaker-profile.dto';
import { UpdateCaretakerProfileDto } from './dto/update-caretaker-profile.dto';
import { GeoService } from '../geo/geo.service';
import { User } from '../auth/entities/user.entity';
import { PARTNERS_SEE_EMAIL, ProfileView, PublicUser, toPublicUser } from './public-profile.mapper';

@Injectable()
export class UsersService {
    constructor(
        private readonly usersRepository: UsersRepository,
        private readonly geoService: GeoService,
    ) {}

    /**
     * GET /users/:id. The person themself gets the full account; the other side of an accepted
     * booking gets phone and full address (CONTACT); everyone else, also anonymous callers, only
     * the public whitelist with obfuscated coordinates (OI-166). Booking partners also keep the
     * e-mail while PARTNERS_SEE_EMAIL is on; strangers never get it.
     */
    async getPublicProfile(id: string, viewerId?: string): Promise<User | PublicUser> {
        const user = await this.usersRepository.findUserById(id);
        // Staff accounts ([L]) have no public profile.
        if (!user || !isMemberAccount(user)) {
            throw new NotFoundException('Користувача не знайдено');
        }
        if (viewerId !== undefined && viewerId === user.id) {
            return user;
        }

        const isContact =
            viewerId !== undefined &&
            (await this.usersRepository.haveAcceptedBooking(viewerId, user.id));
        if (isContact) {
            return toPublicUser(user, ProfileView.CONTACT, { withEmail: PARTNERS_SEE_EMAIL });
        }

        const profile = user.caretakerProfile;
        if (
            profile &&
            profile.addressIsPublic === false &&
            profile.serviceLatitude !== null &&
            profile.serviceLongitude !== null
        ) {
            const obfuscated = this.geoService.obfuscateLocation(
                profile.serviceLatitude,
                profile.serviceLongitude,
                profile.id,
            );
            profile.serviceLatitude = obfuscated.latitude;
            profile.serviceLongitude = obfuscated.longitude;
        }
        return toPublicUser(user, ProfileView.PUBLIC);
    }

    updateUser(userId: string, dto: UpdateUserDto) {
        return this.usersRepository.updateUser(userId, dto);
    }

    setAvatarUrl(userId: string, url: string | null) {
        return this.usersRepository.setAvatarUrl(userId, url);
    }

    async createCaretakerProfile(userId: string, dto: CreateCaretakerProfileDto) {
        const existing = await this.usersRepository.findCaretakerProfileByUserId(userId);
        if (existing) {
            throw new ConflictException('Профіль виконавця вже існує');
        }
        return this.usersRepository.createCaretakerProfile(userId, dto);
    }

    async updateCaretakerProfile(userId: string, dto: UpdateCaretakerProfileDto) {
        const existing = await this.usersRepository.findCaretakerProfileByUserId(userId);
        if (!existing) {
            throw new NotFoundException('Профіль виконавця не знайдено');
        }
        return this.usersRepository.updateCaretakerProfile(userId, dto);
    }
}
