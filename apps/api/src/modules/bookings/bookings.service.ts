import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BookingsRepository } from './bookings.repository';
import { CreateBookingDto } from './dto/create-booking.dto';
import { UpdateBookingStatusDto } from './dto/update-booking-status.dto';
import { BookingStatus, ServiceType } from '@pet-care/shared';
import { Booking } from './entities/booking.entity';
import { Pet } from '../pets/entities/pet.entity';
import { TrackingService } from '../tracking/tracking.service';
import { ChatService } from '../chat/chat.service';
import { ChatGateway } from '../chat/chat.gateway';
import { BookingPricingService } from './booking-pricing.service';
import { BookingReachabilityService } from './reachability/booking-reachability.service';
import { GeoService } from '../geo/geo.service';
import { BookingView, toBookingView } from './booking-view';

@Injectable()
export class BookingsService {
    constructor(
        private readonly bookingsRepository: BookingsRepository,
        private readonly trackingService: TrackingService,
        private readonly pricingService: BookingPricingService,
        private readonly chatService: ChatService,
        private readonly chatGateway: ChatGateway,
        private readonly reachability: BookingReachabilityService,
        private readonly geoService: GeoService,
        @InjectRepository(Pet)
        private readonly petRepo: Repository<Pet>,
    ) {}

    // HANDOVER_PENDING and RETURN_PENDING can only be exited via confirm endpoints, not via PATCH /status
    private readonly VALID_TRANSITIONS: Record<BookingStatus, BookingStatus[]> = {
        [BookingStatus.PENDING]:           [BookingStatus.CONFIRMED, BookingStatus.CANCELLED],
        [BookingStatus.CONFIRMED]:         [BookingStatus.HANDOVER_PENDING, BookingStatus.CANCELLED],
        [BookingStatus.HANDOVER_PENDING]:  [],
        [BookingStatus.IN_PROGRESS]:       [BookingStatus.RETURN_PENDING, BookingStatus.CANCELLED],
        [BookingStatus.RETURN_PENDING]:    [],
        [BookingStatus.COMPLETED]:         [],
        [BookingStatus.CANCELLED]:         [],
    };

    // Who may make each PATCH /status move (P1-5). The caretaker accepts the booking and starts the
    // handover and the return (the web shows those buttons only to them); either side may cancel.
    // Handover and return themselves are confirmed by both sides via the confirm-* endpoints.
    private static readonly CARETAKER_ONLY_TARGETS: ReadonlySet<BookingStatus> = new Set([
        BookingStatus.CONFIRMED,
        BookingStatus.HANDOVER_PENDING,
        BookingStatus.RETURN_PENDING,
    ]);

    async create(ownerId: string, dto: CreateBookingDto): Promise<Booking> {
        const pet = await this.petRepo.findOne({ where: { id: dto.petId } });
        if (!pet) {
            throw new NotFoundException('Тваринку не знайдено');
        }
        if (pet.ownerId !== ownerId) {
            throw new ForbiddenException('Це не ваша тваринка');
        }

        if (dto.scheduledEnd <= dto.scheduledStart) {
            throw new BadRequestException('Кінець замовлення має бути пізніше за початок');
        }

        const { price } = await this.pricingService.calculate({
            tierId: dto.tierId,
            addonIds: dto.addonIds ?? [],
            pet,
            scheduledStart: dto.scheduledStart,
            scheduledEnd: dto.scheduledEnd,
        });

        // BOARDING: the pet stays at the sitter's place → the sitter's service location is used
        // (resolved by the reachability check, not copied to the booking — privacy).
        const isBoarding = dto.serviceType === ServiceType.BOARDING;
        if (isBoarding && !(await this.reachability.getSitterBase(dto.caretakerId))) {
            throw new BadRequestException(
                'Ситер ще не вказав адресу, де доглядатиме тварину, тож перетримку зараз замовити не можна',
            );
        }
        const locationAddress = isBoarding ? null : (dto.address?.trim() ?? null);
        const locationLatitude = isBoarding ? null : (dto.latitude ?? null);
        const locationLongitude = isBoarding ? null : (dto.longitude ?? null);

        // Рівень «б»: чи встигає ситер доїхати з сусіднього замовлення (час через OSRM).
        await this.reachability.assertReachable(
            {
                caretakerId: dto.caretakerId,
                serviceType: dto.serviceType,
                scheduledStart: dto.scheduledStart,
                scheduledEnd: dto.scheduledEnd,
                locationLatitude,
                locationLongitude,
            },
            'create',
        );

        const booking = await this.bookingsRepository.create(ownerId, {
            caretakerId: dto.caretakerId,
            petId: dto.petId,
            serviceType: dto.serviceType,
            scheduledStart: dto.scheduledStart,
            scheduledEnd: dto.scheduledEnd,
            tierId: dto.tierId,
            addonIds: dto.addonIds ?? [],
            price,
            notes: dto.notes ?? null,
            locationAddress,
            locationLatitude,
            locationLongitude,
        });

        // Auto-create розмову між owner і caretaker (idempotent — якщо вже існує, поверне існуючу).
        try {
            const conv = await this.chatService.startConversation(
                ownerId,
                dto.caretakerId,
            );
            this.chatGateway.addParticipantsToRoom(conv.id, [
                conv.participantAId,
                conv.participantBId,
            ]);
        } catch {
            // Не блокуємо створення замовлення якщо чат впав.
        }

        return booking;
    }

    getMyBookings(userId: string): Promise<Booking[]> {
        return this.bookingsRepository.findByUser(userId);
    }

    async getOne(id: string, userId: string): Promise<BookingView> {
        const booking = await this.bookingsRepository.findById(id);
        if (!booking) throw new NotFoundException('Замовлення не знайдено');
        if (booking.ownerId !== userId && booking.caretakerId !== userId) {
            throw new ForbiddenException('Немає доступу');
        }
        return toBookingView(booking, userId, this.geoService);
    }

    async updateStatus(id: string, userId: string, dto: UpdateBookingStatusDto): Promise<BookingView> {
        return toBookingView(await this.applyStatus(id, userId, dto), userId, this.geoService);
    }

    async confirmHandover(bookingId: string, userId: string): Promise<BookingView> {
        return toBookingView(await this.applyHandover(bookingId, userId), userId, this.geoService);
    }

    async confirmReturn(bookingId: string, userId: string): Promise<BookingView> {
        return toBookingView(await this.applyReturn(bookingId, userId), userId, this.geoService);
    }

    private async applyStatus(id: string, userId: string, dto: UpdateBookingStatusDto): Promise<Booking> {
        const booking = await this.bookingsRepository.findById(id);
        if (!booking) throw new NotFoundException('Замовлення не знайдено');

        if (booking.ownerId !== userId && booking.caretakerId !== userId) {
            throw new ForbiddenException('Немає доступу');
        }

        const allowed = this.VALID_TRANSITIONS[booking.status];
        if (!allowed.includes(dto.status)) {
            throw new BadRequestException(
                `Неможливо перейти зі статусу ${booking.status} до ${dto.status}`,
            );
        }

        if (BookingsService.CARETAKER_ONLY_TARGETS.has(dto.status) && userId !== booking.caretakerId) {
            throw new ForbiddenException('Цю дію може виконати лише доглядальник');
        }

        if (dto.status === BookingStatus.CANCELLED) {
            const reason = dto.cancellationReason?.trim();
            if (!reason) {
                throw new BadRequestException(
                    'Вкажіть причину скасування',
                );
            }
            const updated = await this.bookingsRepository.updateStatus(
                id,
                dto.status,
                {
                    cancellationReason: reason,
                    cancelledByUserId: userId,
                    cancelledAt: new Date(),
                },
            );
            await this.trackingService.cancelSession(booking.id);
            return updated;
        }

        if (dto.status === BookingStatus.CONFIRMED) {
            // Re-check at confirmation: since creation the sitter may have accepted other bookings.
            await this.reachability.assertReachable(booking, 'confirm');
        }

        return this.bookingsRepository.updateStatus(id, dto.status);
    }

    private async applyHandover(bookingId: string, userId: string): Promise<Booking> {
        const booking = await this.bookingsRepository.findById(bookingId);
        if (!booking) throw new NotFoundException('Замовлення не знайдено');

        if (booking.ownerId !== userId && booking.caretakerId !== userId) {
            throw new ForbiddenException('Немає доступу');
        }

        if (booking.status !== BookingStatus.HANDOVER_PENDING) {
            throw new BadRequestException('Підтвердити передачу можна тільки зі статусу HANDOVER_PENDING');
        }

        const isOwner = userId === booking.ownerId;
        const field = isOwner ? 'handoverConfirmedByOwner' : 'handoverConfirmedByCaretaker';
        const isAlreadyConfirmed = isOwner ? booking.handoverConfirmedByOwner : booking.handoverConfirmedByCaretaker;

        if (isAlreadyConfirmed) {
            throw new ConflictException('Ви вже підтвердили передачу');
        }

        const updated = await this.bookingsRepository.setConfirmationFlag(bookingId, field);

        if (updated.handoverConfirmedByOwner && updated.handoverConfirmedByCaretaker) {
            const inProgress = await this.bookingsRepository.updateStatus(bookingId, BookingStatus.IN_PROGRESS, { actualStart: new Date() });
            await this.trackingService.createSession(bookingId);
            return inProgress;
        }

        return updated;
    }

    private async applyReturn(bookingId: string, userId: string): Promise<Booking> {
        const booking = await this.bookingsRepository.findById(bookingId);
        if (!booking) throw new NotFoundException('Замовлення не знайдено');

        if (booking.ownerId !== userId && booking.caretakerId !== userId) {
            throw new ForbiddenException('Немає доступу');
        }

        if (booking.status !== BookingStatus.RETURN_PENDING) {
            throw new BadRequestException('Підтвердити повернення можна тільки зі статусу RETURN_PENDING');
        }

        const isOwner = userId === booking.ownerId;
        const field = isOwner ? 'returnConfirmedByOwner' : 'returnConfirmedByCaretaker';
        const alreadyConfirmed = isOwner ? booking.returnConfirmedByOwner : booking.returnConfirmedByCaretaker;

        if (alreadyConfirmed) {
            throw new ConflictException('Ви вже підтвердили повернення');
        }

        const updated = await this.bookingsRepository.setConfirmationFlag(bookingId, field);

        if (updated.returnConfirmedByOwner && updated.returnConfirmedByCaretaker) {
            const completed = await this.bookingsRepository.updateStatus(bookingId, BookingStatus.COMPLETED, { actualEnd: new Date() });
            await this.trackingService.completeSession(bookingId);
            return completed;
        }

        return updated;
    }
}
