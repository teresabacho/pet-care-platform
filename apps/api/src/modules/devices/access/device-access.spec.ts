import { DeviceAccessRelation, DeviceType, PlatformRole } from '@pet-care/shared';
import { DeviceAccessFacts, DeviceAction, decideDeviceAccess } from './device-access.policy';
import { clip } from './device-track.service';
import { CLAIM_CODE_ALPHABET, generateClaimCode, normalizeClaimCode } from '../catalog/claim-code';

const OWNER = 'owner';
const OTHER = 'other';
const OWNED_SINCE = new Date('2026-11-01T00:00:00Z');
const BOOKING_START = new Date('2026-11-10T08:00:00Z');
const WALK_START = new Date('2026-11-10T09:00:00Z');

function facts(over: Partial<DeviceAccessFacts> & { role?: PlatformRole | null; userId?: string; type?: DeviceType }): DeviceAccessFacts {
    return {
        user: { id: over.userId ?? OTHER, platformRole: over.role ?? null },
        device: {
            id: 'd1',
            type: over.type ?? DeviceType.TRACKER,
            userId: OWNER,
            petId: over.type === DeviceType.PHONE ? null : 'pet',
            ownedSince: OWNED_SINCE,
        },
        caretakerBooking: over.caretakerBooking ?? null,
        ownerWalk: over.ownerWalk ?? null,
        supportGrant: over.supportGrant ?? null,
    };
}

const ALL = Object.values(DeviceAction);
const allowed = (f: DeviceAccessFacts): DeviceAction[] => {
    const d = decideDeviceAccess(f);
    return d ? ALL.filter((a) => d.actions.has(a)) : [];
};

describe('decideDeviceAccess — the device access matrix', () => {
    it('owner: everything except custom commands, positions since ownership', () => {
        const d = decideDeviceAccess(facts({ userId: OWNER }))!;
        expect(d.relation).toBe(DeviceAccessRelation.OWNER);
        expect(allowed(facts({ userId: OWNER }))).toEqual(ALL.filter((a) => a !== DeviceAction.SEND_CUSTOM_COMMAND));
        expect(d.scope.windows).toEqual([{ from: OWNED_SINCE, to: null }]);
        expect(d.auditGrantId).toBeNull();
    });

    it('owner who is also admin may send custom commands', () => {
        expect(allowed(facts({ userId: OWNER, role: PlatformRole.ADMIN }))).toContain(DeviceAction.SEND_CUSTOM_COMMAND);
    });

    it('owner with no ownedSince (legacy / kept history) sees all positions', () => {
        const f = facts({ userId: OWNER });
        f.device.ownedSince = null;
        expect(decideDeviceAccess(f)!.scope.windows[0].from.getTime()).toBe(0);
    });

    it('stranger: no access at all', () => {
        expect(decideDeviceAccess(facts({}))).toBeNull();
    });

    it('caretaker during an active booking: status, positions since the booking began, preset commands', () => {
        const f = facts({ caretakerBooking: { id: 'b1', startedAt: BOOKING_START } });
        const d = decideDeviceAccess(f)!;
        expect(d.relation).toBe(DeviceAccessRelation.CARETAKER);
        expect(d.bookingId).toBe('b1');
        expect(allowed(f)).toEqual([
            DeviceAction.VIEW,
            DeviceAction.VIEW_STATUS,
            DeviceAction.VIEW_POSITIONS,
            DeviceAction.SEND_COMMAND,
        ]);
        expect(d.scope.windows).toEqual([{ from: BOOKING_START, to: null }]);
    });

    it('caretaker scope never reaches before the owner got the device', () => {
        const f = facts({ caretakerBooking: { id: 'b1', startedAt: new Date('2026-10-01T00:00:00Z') } });
        expect(decideDeviceAccess(f)!.scope.windows[0].from).toEqual(OWNED_SINCE);
    });

    it('caretaker booking facts do not apply to a phone or a tracker without a pet', () => {
        expect(decideDeviceAccess(facts({ type: DeviceType.PHONE, caretakerBooking: { id: 'b', startedAt: BOOKING_START } }))).toBeNull();
        const f = facts({ caretakerBooking: { id: 'b', startedAt: BOOKING_START } });
        f.device.petId = null;
        expect(decideDeviceAccess(f)).toBeNull();
    });

    it('pet owner during a running walk: only the caretaker’s phone positions from the walk start', () => {
        const f = facts({ type: DeviceType.PHONE, ownerWalk: { bookingId: 'b2', startedAt: WALK_START } });
        const d = decideDeviceAccess(f)!;
        expect(d.relation).toBe(DeviceAccessRelation.BOOKING_OWNER);
        expect(allowed(f)).toEqual([DeviceAction.VIEW, DeviceAction.VIEW_POSITIONS]);
        expect(d.scope.windows).toEqual([{ from: WALK_START, to: null }]);
    });

    it('walk facts never open a tracker', () => {
        expect(decideDeviceAccess(facts({ ownerWalk: { bookingId: 'b2', startedAt: WALK_START } }))).toBeNull();
    });

    it.each([PlatformRole.SUPPORT, PlatformRole.ADMIN])('%s without a grant: status, no coordinates', (role) => {
        const f = facts({ role });
        const d = decideDeviceAccess(f)!;
        expect(d.relation).toBe(DeviceAccessRelation.STAFF);
        expect(d.actions.has(DeviceAction.VIEW_STATUS)).toBe(true);
        expect(d.actions.has(DeviceAction.VIEW_POSITIONS)).toBe(false);
        expect(d.actions.has(DeviceAction.SEND_COMMAND)).toBe(false);
        expect(d.actions.has(DeviceAction.MANAGE)).toBe(false);
        expect(d.scope.windows).toEqual([]);
    });

    it('custom commands: admin yes, support no', () => {
        expect(allowed(facts({ role: PlatformRole.ADMIN }))).toContain(DeviceAction.SEND_CUSTOM_COMMAND);
        expect(allowed(facts({ role: PlatformRole.SUPPORT }))).not.toContain(DeviceAction.SEND_CUSTOM_COMMAND);
    });

    it('staff with an active owner grant: coordinates, and every read is audited', () => {
        const f = facts({ role: PlatformRole.SUPPORT, supportGrant: { id: 'g1' } });
        const d = decideDeviceAccess(f)!;
        expect(d.actions.has(DeviceAction.VIEW_POSITIONS)).toBe(true);
        expect(d.auditGrantId).toBe('g1');
        expect(d.scope.windows).toEqual([{ from: OWNED_SINCE, to: null }]);
    });

    it('a grant alone (not staff) gives nothing', () => {
        expect(decideDeviceAccess(facts({ supportGrant: { id: 'g1' } }))).toBeNull();
    });

    it('a free device (no owner): staff sees status only, nobody can claim rights by booking', () => {
        const f = facts({ role: PlatformRole.ADMIN, supportGrant: { id: 'g1' } });
        f.device.userId = null;
        const d = decideDeviceAccess(f)!;
        expect(d.actions.has(DeviceAction.VIEW_POSITIONS)).toBe(false);
        const c = facts({ caretakerBooking: { id: 'b', startedAt: BOOKING_START } });
        c.device.userId = null;
        expect(decideDeviceAccess(c)).toBeNull();
    });
});

describe('clip', () => {
    const t = (h: number) => new Date(Date.UTC(2026, 10, 10, h));
    it('intersects open and closed windows with the range', () => {
        expect(clip([{ from: t(8), to: null }], t(0), t(12))).toEqual([{ from: t(8), to: t(12) }]);
        expect(clip([{ from: t(0), to: t(5) }], t(3), t(12))).toEqual([{ from: t(3), to: t(5) }]);
        expect(clip([{ from: t(13), to: null }], t(0), t(12))).toEqual([]);
        expect(clip([], t(0), t(12))).toEqual([]);
    });
});

describe('claim code', () => {
    it('8 unambiguous symbols in two groups', () => {
        for (let i = 0; i < 50; i++) {
            const code = generateClaimCode();
            expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
            for (const ch of code.replace('-', '')) expect(CLAIM_CODE_ALPHABET).toContain(ch);
        }
    });

    it('normalizes what people type, rejects impossible codes', () => {
        expect(normalizeClaimCode(' abcd efgh ')).toBe('ABCDEFGH');
        expect(normalizeClaimCode('ABCD-EFGH')).toBe('ABCDEFGH');
        expect(normalizeClaimCode('ABCD-EFG')).toBeNull();
        expect(normalizeClaimCode('ABCD-EFG0')).toBeNull(); // 0 is not in the alphabet
    });
});
