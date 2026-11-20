import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, QueryFailedError, Repository } from 'typeorm';
import {
    DeviceAccessRelation,
    DevicePetDto,
    DeviceProtocol,
    DeviceType,
    PetTrackerResponse,
    WalkSegmentStatus,
} from '@pet-care/shared';
import { Device } from './entities/device.entity';
import { Pet } from '../pets/entities/pet.entity';
import { CaretakerProfile } from '../users/entities/caretaker-profile.entity';
import { CreateDeviceDto } from './dto/create-device.dto';
import { UpdateDeviceDto } from './dto/update-device.dto';
import { DeviceAccessService, DeviceActor } from './access/device-access.service';
import { DEVICE_ACCESS_BOOKING_STATUSES } from './access/device-access.policy';

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class DevicesService {
    constructor(
        @InjectRepository(Device) private readonly repo: Repository<Device>,
        @InjectRepository(Pet) private readonly petRepo: Repository<Pet>,
        @InjectRepository(CaretakerProfile) private readonly profileRepo: Repository<CaretakerProfile>,
        private readonly access: DeviceAccessService,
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

    async findMine(userId: string): Promise<Device[]> {
        return this.withPets(await this.repo.find({ where: { userId }, order: { createdAt: 'ASC' } }));
    }

    /**
     * Sets `petSummary` (name, species, breed, photo) on each device. Call it only for devices the
     * caller may see: whoever may see a tracker may see which pet it is on.
     */
    async withPets<T extends Device>(devices: T[]): Promise<T[]> {
        const ids = [...new Set(devices.map((d) => d.petId).filter((id): id is string => !!id))];
        const pets = ids.length
            ? await this.petRepo.find({
                  where: { id: In(ids) },
                  select: { id: true, name: true, species: true, breed: true, photoUrl: true },
              })
            : [];
        const byId = new Map(pets.map((p) => [p.id, toDevicePet(p)]));
        for (const d of devices) d.petSummary = d.petId ? (byId.get(d.petId) ?? null) : null;
        return devices;
    }

    /**
     * The tracker on a pet, for the pet page. Only the pet's owner (who owns the tracker) and the
     * caretaker of a booking that gives device access right now ([K2]) get it; everyone else —
     * including staff and sitters of past or future bookings — gets `null`, never a 403, so the
     * answer reveals nothing about whether a tracker exists.
     */
    async trackerForPet(actor: DeviceActor, petId: string): Promise<PetTrackerResponse> {
        const pet = await this.petRepo.findOne({ where: { id: petId }, select: { id: true, ownerId: true } });
        if (!pet) return { tracker: null };
        const trackers = await this.repo.find({
            where: { type: DeviceType.TRACKER, petId },
            order: { createdAt: 'ASC' },
        });
        for (const device of trackers) {
            const access = await this.access.evaluate(actor, device);
            if (!access) continue;
            const isPetOwner = access.relation === DeviceAccessRelation.OWNER && pet.ownerId === actor.id;
            if (isPetOwner || access.relation === DeviceAccessRelation.CARETAKER) {
                return {
                    tracker: {
                        id: device.id,
                        name: device.name,
                        model: device.model,
                        relation: isPetOwner ? DeviceAccessRelation.OWNER : DeviceAccessRelation.CARETAKER,
                    },
                };
            }
        }
        return { tracker: null };
    }

    /** `device` comes from DeviceAccessService.require(…, MANAGE): the caller is its owner. */
    async update(device: Device, userId: string, dto: UpdateDeviceDto): Promise<Device> {
        if (dto.petId !== undefined) {
            await this.assertTypeRules(userId, device.type, dto.petId);
            if (device.type === DeviceType.TRACKER && dto.petId !== device.petId) {
                await this.assertNoRunningWalk(device, [device.petId, dto.petId]);
            }
        }
        Object.assign(device, {
            ...(dto.model !== undefined && { model: dto.model }),
            ...(dto.name !== undefined && { name: dto.name }),
            ...(dto.petId !== undefined && { petId: dto.petId }),
            ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        });
        const saved = await this.repo.save(device);
        return (await this.withPets([saved]))[0];
    }

    /**
     * The live walk feed resolves a tracker to the running walk of ITS pet (DeviceWalkResolver), so
     * moving it mid-walk would split one walk's points between two pets. Blocked while either pet
     * is out on a walk; between walks the move is allowed (the caretaker's access follows the pet).
     */
    private async assertNoRunningWalk(device: Device, petIds: Array<string | null>): Promise<void> {
        const ids = petIds.filter((id): id is string => !!id);
        if (!ids.length || !device.userId) return;
        const rows = await this.repo.manager.query<Array<{ id: string }>>(
            `SELECT ws.id
             FROM walk_segments ws
             JOIN tracking_sessions s ON s.id = ws.session_id
             JOIN bookings b ON b.id = s.booking_id
             WHERE ws.status = $1 AND b.status::text = ANY($2::text[])
               AND b.pet_id = ANY($3::uuid[]) AND b.owner_id = $4
             LIMIT 1`,
            [WalkSegmentStatus.ACTIVE, [...DEVICE_ACCESS_BOOKING_STATUSES], ids, device.userId],
        );
        if (rows.length) {
            throw new ConflictException(
                'Зараз триває прогулянка з цією твариною. Змінити тварину трекера можна після її завершення.',
            );
        }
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

function toDevicePet(p: Pick<Pet, 'id' | 'name' | 'species' | 'breed' | 'photoUrl'>): DevicePetDto {
    return { id: p.id, name: p.name, species: p.species, breed: p.breed, photoUrl: p.photoUrl };
}
