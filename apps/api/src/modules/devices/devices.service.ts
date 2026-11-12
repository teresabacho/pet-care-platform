import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { DeviceProtocol, DeviceType } from '@pet-care/shared';
import { Device } from './entities/device.entity';
import { Pet } from '../pets/entities/pet.entity';
import { CaretakerProfile } from '../users/entities/caretaker-profile.entity';
import { CreateDeviceDto } from './dto/create-device.dto';
import { UpdateDeviceDto } from './dto/update-device.dto';

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class DevicesService {
    constructor(
        @InjectRepository(Device) private readonly repo: Repository<Device>,
        @InjectRepository(Pet) private readonly petRepo: Repository<Pet>,
        @InjectRepository(CaretakerProfile) private readonly profileRepo: Repository<CaretakerProfile>,
    ) {}

    /**
     * Register a device directly. Caretakers add their PHONE here. A TRACKER enters the platform
     * through the catalog (admin adds it free → owner claims it with the code), so registering one
     * directly is reserved for platform admins (research devices) and the CLI: otherwise anyone could
     * squat on an IMEI they read off someone else's tracker.
     */
    async create(
        userId: string,
        dto: CreateDeviceDto,
        opts: { allowTracker: boolean; staff?: boolean },
    ): Promise<Device> {
        if (dto.type === DeviceType.TRACKER && !opts.allowTracker) {
            throw new ForbiddenException(
                'Трекер додається за номером і кодом з коробки (POST /devices/claim)',
            );
        }
        // A staff account owns research / test devices without pets or a caretaker profile ([L]).
        if (opts.staff) {
            if (dto.petId) throw new BadRequestException('Пристрій адміністрації не прив’язується до тварини');
        } else {
            await this.assertTypeRules(userId, dto.type, dto.petId);
        }
        const device = this.repo.create({
            type: dto.type,
            protocol: dto.protocol,
            model: dto.model ?? null,
            name: dto.name,
            externalId: dto.externalId,
            userId,
            petId: dto.petId ?? null,
            ownedSince: null,
        });
        try {
            return await this.repo.save(device);
        } catch (err) {
            throw this.mapUniqueViolation(err);
        }
    }

    findMine(userId: string): Promise<Device[]> {
        return this.repo.find({ where: { userId }, order: { createdAt: 'ASC' } });
    }

    /** `device` comes from DeviceAccessService.require(…, MANAGE): the caller is its owner. */
    async update(device: Device, userId: string, dto: UpdateDeviceDto): Promise<Device> {
        if (dto.petId !== undefined) await this.assertTypeRules(userId, device.type, dto.petId);
        Object.assign(device, {
            ...(dto.model !== undefined && { model: dto.model }),
            ...(dto.name !== undefined && { name: dto.name }),
            ...(dto.petId !== undefined && { petId: dto.petId }),
            ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        });
        return this.repo.save(device);
    }

    /** Delete with all raw positions. Catalog trackers are released instead (they go back to the catalog). */
    async remove(device: Device): Promise<void> {
        if (device.modelId && device.type === DeviceType.TRACKER) {
            throw new BadRequestException('Трекер з каталогу не видаляється — відв’яжіть його (POST /devices/:id/release)');
        }
        await this.repo.remove(device);
    }

    /** Resolve an incoming position source to a registered device (import, future TCP receiver). */
    findByExternalId(externalId: string, protocol?: DeviceProtocol): Promise<Device | null> {
        return this.repo.findOne({ where: { externalId, ...(protocol && { protocol }) } });
    }

    private async assertTypeRules(userId: string, type: DeviceType, petId: string | undefined): Promise<void> {
        if (type === DeviceType.PHONE) {
            if (petId) throw new BadRequestException('Телефон не прив’язується до тварини');
            // A user may be both owner and caretaker; having a caretaker profile is what counts.
            const isCaretaker = await this.profileRepo.exists({ where: { userId } });
            if (!isCaretaker) {
                throw new ForbiddenException('Телефон може зареєструвати лише доглядальник');
            }
            return;
        }
        if (petId) {
            const pet = await this.petRepo.findOne({ where: { id: petId } });
            if (!pet) throw new NotFoundException('Тварину не знайдено');
            if (pet.ownerId !== userId) throw new ForbiddenException('Ви не є власником цієї тварини');
        }
    }

    private mapUniqueViolation(err: unknown): unknown {
        if (err instanceof QueryFailedError && (err.driverError as { code?: string }).code === UNIQUE_VIOLATION) {
            return new ConflictException('Пристрій з таким ідентифікатором уже зареєстровано');
        }
        return err;
    }
}
