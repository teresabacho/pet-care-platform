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

    async create(userId: string, dto: CreateDeviceDto): Promise<Device> {
        await this.assertTypeRules(userId, dto.type, dto.petId);
        const device = this.repo.create({
            type: dto.type,
            protocol: dto.protocol,
            model: dto.model ?? null,
            name: dto.name,
            externalId: dto.externalId,
            userId,
            petId: dto.petId ?? null,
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

    async findMineById(id: string, userId: string): Promise<Device> {
        const device = await this.repo.findOne({ where: { id } });
        if (!device) throw new NotFoundException('Пристрій не знайдено');
        if (device.userId !== userId) throw new ForbiddenException('Доступ заборонено: це не ваш пристрій');
        return device;
    }

    async update(id: string, userId: string, dto: UpdateDeviceDto): Promise<Device> {
        const device = await this.findMineById(id, userId);
        if (dto.petId !== undefined) await this.assertTypeRules(userId, device.type, dto.petId);
        Object.assign(device, {
            ...(dto.model !== undefined && { model: dto.model }),
            ...(dto.name !== undefined && { name: dto.name }),
            ...(dto.petId !== undefined && { petId: dto.petId }),
            ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        });
        return this.repo.save(device);
    }

    async remove(id: string, userId: string): Promise<void> {
        const device = await this.findMineById(id, userId);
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
