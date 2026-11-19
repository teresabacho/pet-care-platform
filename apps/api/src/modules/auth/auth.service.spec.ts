import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { FindOperator, Repository } from 'typeorm';
import { UserRole } from '@pet-care/shared';
import { AuthService, hashRefreshToken } from './auth.service';
import { Session } from './entities/session.entity';
import { User } from './entities/user.entity';

const REFRESH_SECRET = 'unit-refresh-secret';

describe('AuthService.refresh (P1-4)', () => {
    const jwt = new JwtService({ secret: 'unit-access-secret' });
    const config = {
        get: (key: string) =>
            ({ JWT_REFRESH_SECRET: REFRESH_SECRET, JWT_REFRESH_EXPIRATION: '7d' })[key],
    } as unknown as ConfigService;

    const user = { id: 'user-1', email: 'unit@test.com', role: UserRole.OWNER, platformRole: null } as User;
    let sessionRepo: {
        findOne: jest.Mock;
        delete: jest.Mock;
        create: jest.Mock;
        save: jest.Mock;
    };
    let service: AuthService;

    beforeEach(() => {
        sessionRepo = {
            findOne: jest.fn(),
            delete: jest.fn().mockResolvedValue(undefined),
            create: jest.fn((s: Partial<Session>) => s),
            save: jest.fn((s: Partial<Session>) => Promise.resolve(s)),
        };
        service = new AuthService(
            {} as Repository<User>,
            sessionRepo as unknown as Repository<Session>,
            jwt,
            config,
        );
    });

    function refreshTokenFor(sub: string, secret = REFRESH_SECRET): string {
        return jwt.sign({ sub }, { secret, expiresIn: '7d' });
    }

    it('looks up one live session of the user in the token, by the token digest', async () => {
        const token = refreshTokenFor(user.id);
        sessionRepo.findOne.mockResolvedValue({ id: 's1', userId: user.id, user });

        const result = await service.refresh(token);

        expect(sessionRepo.findOne).toHaveBeenCalledTimes(1);
        const where = (sessionRepo.findOne.mock.calls[0][0] as { where: Record<string, unknown> }).where;
        expect(where.userId).toBe(user.id);
        expect(where.refreshTokenHash).toBe(hashRefreshToken(token));
        expect(where.expiresAt).toBeInstanceOf(FindOperator);
        expect(sessionRepo.delete).toHaveBeenCalledWith('s1');
        expect(result.refresh_token).not.toBe(token);
    });

    it('rejects a token signed with another secret without touching the database', async () => {
        await expect(service.refresh(refreshTokenFor(user.id, 'wrong-secret'))).rejects.toBeInstanceOf(
            UnauthorizedException,
        );
        expect(sessionRepo.findOne).not.toHaveBeenCalled();
    });

    it('rejects garbage without touching the database', async () => {
        await expect(service.refresh('not.a.jwt')).rejects.toBeInstanceOf(UnauthorizedException);
        expect(sessionRepo.findOne).not.toHaveBeenCalled();
    });

    it('rejects a valid token whose session is gone (already used or logged out)', async () => {
        sessionRepo.findOne.mockResolvedValue(null);
        await expect(service.refresh(refreshTokenFor(user.id))).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('gives two sessions created at the same moment different refresh tokens', async () => {
        const a = await service.createSession(user);
        const b = await service.createSession(user);
        expect(a.refresh_token).not.toBe(b.refresh_token);
    });

    it('digests differ for tokens that share their first 72 bytes', () => {
        const prefix = 'x'.repeat(80);
        expect(hashRefreshToken(`${prefix}a`)).not.toBe(hashRefreshToken(`${prefix}b`));
    });
});
