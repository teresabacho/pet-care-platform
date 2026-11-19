import { User } from '../auth/entities/user.entity';
import { GeoService } from '../geo/geo.service';
import {
    CONTACT_BOOKING_STATUSES,
    PARTNERS_SEE_EMAIL,
    ProfileView,
    PublicUser,
    toPublicUser,
} from '../users/public-profile.mapper';
import { Booking } from './entities/booking.entity';

/** A booking as its owner or caretaker receives it: the other side reduced by the OI-166 rules. */
export type BookingView = Omit<Booking, 'owner' | 'caretaker'> & {
    owner?: User | PublicUser;
    caretaker?: User | PublicUser;
};

/**
 * The viewer keeps their own full account. The other side is the CONTACT view (phone, full
 * address, exact coordinates) once the caretaker accepted the booking and it is not cancelled;
 * before that, and after a cancellation, only the public view with obfuscated coordinates.
 * The other side's e-mail is included while PARTNERS_SEE_EMAIL is on.
 */
export function toBookingView(booking: Booking, viewerId: string, geo: GeoService): BookingView {
    const { owner, caretaker, ...rest } = booking;
    const view = CONTACT_BOOKING_STATUSES.includes(booking.status)
        ? ProfileView.CONTACT
        : ProfileView.PUBLIC;
    const present = (user: User | undefined): User | PublicUser | undefined => {
        if (!user) return user;
        if (user.id === viewerId) return user;
        const cp = user.caretakerProfile;
        if (
            view === ProfileView.PUBLIC &&
            cp &&
            !cp.addressIsPublic &&
            cp.serviceLatitude !== null &&
            cp.serviceLongitude !== null
        ) {
            const fuzzy = geo.obfuscateLocation(cp.serviceLatitude, cp.serviceLongitude, cp.id);
            cp.serviceLatitude = fuzzy.latitude;
            cp.serviceLongitude = fuzzy.longitude;
        }
        return toPublicUser(user, view, { withEmail: PARTNERS_SEE_EMAIL });
    };
    return { ...rest, owner: present(owner), caretaker: present(caretaker) };
}
