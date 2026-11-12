import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    HttpException,
    HttpStatus,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, MoreThan, QueryFailedError, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { DeviceClaimCodeDto, DeviceCommandStatus, DeviceProtocol, DeviceType } from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DeviceModel } from '../entities/device-model.entity';
import { DeviceClaimAttempt } from '../entities/device-claim-attempt.entity';
import { DeviceCommand } from '../entities/device-command.entity';
import { Pet } from '../../pets/entities/pet.entity';
import { User } from '../../auth/entities/user.entity';
import { DeviceSupportService } from '../access/device-support.service';
import { generateClaimCode, normalizeClaimCode } from './claim-code';

const UNIQUE_VIOLATION = '23505';
const BCRYPT_ROUNDS = 10;
// Same answer for an unknown number, a taken device and a wrong code: no way to probe numbers.
const CLAIM_REJECTED = 'Невірний номер пристрою або код. Перевірте наклейку на коробці';

export const CLAIM_MAX_FAILURES_PER_USER = 5;
export const CLAIM_USER_WINDOW_MS = 15 * 60 * 1000;
export const CLAIM_MAX_FAILURES_PER_DEVICE = 10;
export const CLAIM_DEVICE_WINDOW_MS = 60 * 60 * 1000;

// A real hash, so an unknown number costs the same bcrypt time as a wrong code.
const DUMMY_HASH = bcrypt.hashSync('not-a-claim-code', BCRYPT_ROUNDS);

export interface ClaimInput {
    externalId: string;
    claimCode: string;
    petId: string;
    name?: string;
}

/**
 * Device catalog ([K2]): supported models, pre-configured "free" devices, claiming by
 * number + one-time code, release and transfer. Trackers enter the platform only this way.
 */
@Injectable()
export class DeviceCatalogService {
    constructor(
        private readonly dataSource: DataSource,
        @InjectRepository(Device) private readonly devices: Repository<Device>,
        @InjectRepository(DeviceModel) private readonly models: Repository<DeviceModel>,
        @InjectRepository(DeviceClaimAttempt) private readonly attempts: Repository<DeviceClaimAttempt>,
        @InjectRepository(Pet) private readonly pets: Repository<Pet>,
        @InjectRepository(User) private readonly users: Repository<User>,
        private readonly support: DeviceSupportService,
    ) {}

    // ── Models ───────────────────────────────────────────────────────────

    listModels(includeInactive = false): Promise<DeviceModel[]> {
        return this.models.find({ where: includeInactive ? {} : { isActive: true }, order: { name: 'ASC' } });
    }

    async createModel(input: Pick<DeviceModel, 'name' | 'type' | 'protocol'>): Promise<DeviceModel> {
        try {
            return await this.models.save(this.models.create(input));
        } catch (err) {
            throw mapUnique(err, 'Модель з такою назвою вже є в каталозі');
        }
    }

    /** Admin listing: every model with the number of devices that use it. */
    async listModelsWithUsage(): Promise<Array<DeviceModel & { deviceCount: number }>> {
        const [models, counts] = await Promise.all([
            this.listModels(true),
            this.devices
                .createQueryBuilder('d')
                .select('d.model_id', 'modelId')
                .addSelect('COUNT(*)::int', 'n')
                .where('d.model_id IS NOT NULL')
                .groupBy('d.model_id')
                .getRawMany<{ modelId: string; n: number }>(),
        ]);
        const countOf = new Map(counts.map((c) => [c.modelId, Number(c.n)]));
        return models.map((m) => Object.assign(m, { deviceCount: countOf.get(m.id) ?? 0 }));
    }

    /**
     * Name and "supported" can always change. Type and protocol only while no device uses the
     * model: every device keeps its own type/protocol (the receiver matches by them), so changing
     * them under existing devices would make the catalog lie.
     */
    async updateModel(
        id: string,
        patch: { name?: string; type?: DeviceType; protocol?: DeviceProtocol; isActive?: boolean },
    ): Promise<DeviceModel> {
        const model = await this.models.findOne({ where: { id } });
        if (!model) throw new NotFoundException('Модель не знайдено');
        const typeChanges = patch.type !== undefined && patch.type !== model.type;
        const protocolChanges = patch.protocol !== undefined && patch.protocol !== model.protocol;
        if (typeChanges || protocolChanges) {
            const used = await this.devices.count({ where: { modelId: id } });
            if (used > 0) {
                throw new ConflictException(
                    `Тип і протокол не можна змінити: модель уже використовують пристрої (${used}). Можна змінити лише назву або позначити модель як непідтримувану.`,
                );
            }
        }
        if (patch.name !== undefined) model.name = patch.name;
        if (patch.type !== undefined) model.type = patch.type;
        if (patch.protocol !== undefined) model.protocol = patch.protocol;
        if (patch.isActive !== undefined) model.isActive = patch.isActive;
        try {
            return await this.models.save(model);
        } catch (err) {
            throw mapUnique(err, 'Модель з такою назвою вже є в каталозі');
        }
    }

    /** Delete only an unused model; a used one can be marked unsupported instead. */
    async deleteModel(id: string): Promise<void> {
        const model = await this.models.findOne({ where: { id } });
        if (!model) throw new NotFoundException('Модель не знайдено');
        const used = await this.devices.count({ where: { modelId: id } });
        if (used > 0) {
            throw new ConflictException(
                `Модель не можна видалити: її використовують пристрої (${used}). Позначте її як непідтримувану — тоді нові пристрої цієї моделі не додаватимуться.`,
            );
        }
        await this.models.delete(id);
    }

    async findModelByName(name: string): Promise<DeviceModel | null> {
        return this.models.findOne({ where: { name } });
    }

    // ── Free devices ─────────────────────────────────────────────────────

    /** Admin adds a pre-configured device as free. The code is returned once and stored only hashed. */
    async createFreeDevice(input: {
        modelId: string;
        externalId: string;
        name?: string;
    }): Promise<{ device: Device; claimCode: string }> {
        const model = await this.models.findOne({ where: { id: input.modelId } });
        if (!model) throw new NotFoundException('Модель не знайдено');
        if (!model.isActive) throw new BadRequestException('Ця модель більше не підтримується');
        const claimCode = generateClaimCode();
        const device = this.devices.create({
            type: model.type,
            protocol: model.protocol,
            model: model.name,
            modelId: model.id,
            name: input.name ?? model.name,
            externalId: input.externalId,
            userId: null,
            petId: null,
            ownedSince: null,
            claimCodeHash: await hashCode(claimCode),
        });
        try {
            const saved = await this.devices.save(device);
            return { device: saved, claimCode };
        } catch (err) {
            throw mapUnique(err, 'Пристрій з таким ідентифікатором уже зареєстровано');
        }
    }

    /** New code for a free device (lost sticker, or a code that leaked). The old one stops working. */
    async regenerateClaimCode(deviceId: string): Promise<DeviceClaimCodeDto> {
        const device = await this.devices.findOne({ where: { id: deviceId } });
        if (!device) throw new NotFoundException('Пристрій не знайдено');
        if (device.userId) throw new ConflictException('Пристрій уже має власника; спершу його треба відв’язати');
        const claimCode = generateClaimCode();
        await this.devices.update(device.id, { claimCodeHash: await hashCode(claimCode) });
        return { deviceId: device.id, claimCode };
    }

    // ── Claim / release / transfer ───────────────────────────────────────

    /**
     * Owner adds a tracker by the number on the sticker + the one-time code from the box.
     * Unknown number, taken device and wrong code all give the same 400; failures are rate-limited
     * per account and per device (429), so neither guessing codes nor probing numbers works.
     */
    async claim(userId: string, input: ClaimInput, now = new Date()): Promise<Device> {
        const pet = await this.pets.findOne({ where: { id: input.petId } });
        if (!pet) throw new NotFoundException('Тварину не знайдено');
        if (pet.ownerId !== userId) throw new ForbiddenException('Ви не є власником цієї тварини');

        const userFailures = await this.attempts.count({
            where: { userId, createdAt: MoreThan(new Date(now.getTime() - CLAIM_USER_WINDOW_MS)) },
        });
        if (userFailures >= CLAIM_MAX_FAILURES_PER_USER) throw tooMany();

        const device = await this.devices
            .createQueryBuilder('d')
            .addSelect('d.claimCodeHash')
            .where('d.externalId = :externalId', { externalId: input.externalId.trim() })
            .getOne();
        if (device?.userId === userId) return device; // already yours: idempotent
        if (device) {
            const deviceFailures = await this.attempts.count({
                where: { deviceId: device.id, createdAt: MoreThan(new Date(now.getTime() - CLAIM_DEVICE_WINDOW_MS)) },
            });
            if (deviceFailures >= CLAIM_MAX_FAILURES_PER_DEVICE) throw tooMany();
        }

        const code = normalizeClaimCode(input.claimCode);
        const claimable = device && !device.userId && device.isActive && device.type === DeviceType.TRACKER;
        const hash = claimable && device.claimCodeHash ? device.claimCodeHash : DUMMY_HASH;
        const matches = (await bcrypt.compare(code ?? '', hash)) && hash !== DUMMY_HASH && code !== null;
        if (!device || !matches) {
            await this.attempts.insert({ userId, deviceId: device?.id ?? null });
            throw new BadRequestException(CLAIM_REJECTED);
        }

        // Conditional update: two people with the same code cannot both win the race.
        const res = await this.devices.update(
            { id: device.id, userId: IsNull() },
            {
                userId,
                petId: pet.id,
                name: input.name ?? device.name,
                ownedSince: now,
                claimCodeHash: null,
            },
        );
        if (!res.affected) throw new BadRequestException(CLAIM_REJECTED);
        return this.devices.findOneOrFail({ where: { id: device.id } });
    }

    /**
     * Owner gives the tracker back (sold, lost, handed to someone else). It becomes free again with a
     * fresh code, shown once to the releasing owner to pass on. Grants and queued commands end.
     */
    async release(device: Device, now = new Date()): Promise<DeviceClaimCodeDto> {
        if (device.type !== DeviceType.TRACKER) {
            throw new BadRequestException('Відв’язати можна лише трекер; телефон просто видаліть');
        }
        const claimCode = generateClaimCode();
        await this.dataSource.transaction(async (m) => {
            await m.update(Device, device.id, {
                userId: null,
                petId: null,
                ownedSince: null,
                claimCodeHash: await hashCode(claimCode),
            });
            await m.update(
                DeviceCommand,
                { deviceId: device.id, status: DeviceCommandStatus.PENDING },
                { status: DeviceCommandStatus.FAILED, failedAt: now, error: 'Пристрій відв’язано від власника' },
            );
        });
        await this.support.revokeAll(device.id, now);
        return { deviceId: device.id, claimCode };
    }

    /**
     * Admin / CLI: hand a device to another account (OI-068: research devices on the service
     * account → the user's real account). `keepHistory` keeps earlier positions visible to the new owner.
     */
    async transfer(
        deviceId: string,
        email: string,
        opts: { keepHistory?: boolean; petId?: string | null } = {},
        now = new Date(),
    ): Promise<Device> {
        const device = await this.devices.findOne({ where: { id: deviceId } });
        if (!device) throw new NotFoundException('Пристрій не знайдено');
        const user = await this.users.findOne({ where: { email: email.trim() } });
        if (!user) throw new NotFoundException('Користувача з такою поштою не знайдено');
        let petId: string | null = null;
        if (opts.petId) {
            if (device.type !== DeviceType.TRACKER) throw new BadRequestException('Телефон не прив’язується до тварини');
            const pet = await this.pets.findOne({ where: { id: opts.petId } });
            if (!pet || pet.ownerId !== user.id) throw new BadRequestException('Тварина не належить новому власнику');
            petId = pet.id;
        }
        const keep = opts.keepHistory === true;
        await this.devices.update(device.id, {
            userId: user.id,
            petId,
            ownedSince: keep ? device.ownedSince : now,
            claimCodeHash: null,
        });
        await this.support.revokeAll(device.id, now);
        return this.devices.findOneOrFail({ where: { id: device.id } });
    }
}

function hashCode(code: string): Promise<string> {
    return bcrypt.hash(normalizeClaimCode(code) ?? code, BCRYPT_ROUNDS);
}

function tooMany(): HttpException {
    return new HttpException('Забагато невдалих спроб. Спробуйте пізніше', HttpStatus.TOO_MANY_REQUESTS);
}

function mapUnique(err: unknown, message: string): unknown {
    if (err instanceof QueryFailedError && (err.driverError as { code?: string }).code === UNIQUE_VIOLATION) {
        return new ConflictException(message);
    }
    return err;
}
