import { Injectable, ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';
import { createHash, randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { User } from './entities/user.entity';
import { Session } from './entities/session.entity';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { isMemberAccount, isStaffAccount, STAFF_TOKEN_KIND } from './account';

export type AccountKind = 'member' | 'staff';

const BAD_CREDENTIALS = 'Невірний email або пароль';

/**
 * Refresh tokens are stored as a SHA-256 digest. bcrypt must not be used here: it reads only the
 * first 72 bytes, and all refresh JWTs of one user share them (header + sub), so any old token
 * matched the user's newest session. A JWT is long and random, so a fast digest is enough.
 * Sessions stored with the former bcrypt hash no longer match: their owners log in once again.
 */
export function hashRefreshToken(token: string): string {
    return `sha256:${createHash('sha256').update(token).digest('hex')}`;
}

@Injectable()
export class AuthService {
    constructor(
        @InjectRepository(User)
        private readonly userRepository: Repository<User>,
        @InjectRepository(Session)
        private readonly sessionRepository: Repository<Session>,
        private readonly jwtService: JwtService,
        private readonly configService: ConfigService,
    ) {}

    async register(dto: RegisterDto) {
        const existing = await this.userRepository.findOne({
            where: { email: dto.email },
        });
        if (existing) {
            throw new ConflictException('Користувач з таким email вже існує');
        }

        const passwordHash = await bcrypt.hash(dto.password, 10);
        const user = this.userRepository.create({
            email: dto.email,
            passwordHash,
            role: dto.role,
        });
        await this.userRepository.save(user);

        return this.createSession(user);
    }

    /** /login: members only. A staff account gets a hint to use the admin page instead. */
    async login(dto: LoginDto) {
        const user = await this.checkPassword(dto);
        if (isStaffAccount(user)) {
            throw new ForbiddenException('Це акаунт адміністрації — увійдіть на сторінці /admin');
        }
        if (!isMemberAccount(user)) throw new UnauthorizedException(BAD_CREDENTIALS);
        return this.createSession(user);
    }

    /** /admin/auth/login: staff only; a member gets the same answer as a wrong password. */
    async loginStaff(dto: LoginDto) {
        const user = await this.checkPassword(dto);
        if (!isStaffAccount(user)) throw new UnauthorizedException(BAD_CREDENTIALS);
        return this.createSession(user);
    }

    private async checkPassword(dto: LoginDto): Promise<User> {
        const user = await this.userRepository.findOne({
            where: { email: dto.email },
        });
        // A staff account whose invite is not accepted yet has no password (empty hash).
        if (!user || !user.passwordHash) {
            throw new UnauthorizedException(BAD_CREDENTIALS);
        }

        const isPasswordValid = await bcrypt.compare(dto.password, user.passwordHash);
        if (!isPasswordValid) {
            throw new UnauthorizedException(BAD_CREDENTIALS);
        }
        return user;
    }

    async refresh(refreshToken: string, kind: AccountKind = 'member') {
        // P1-4: check the signature first and take the user from the token; then one indexed
        // lookup of that user's live session with this token (before: a bcrypt loop over every
        // session of every user).
        const userId = this.verifyRefreshToken(refreshToken);
        const validSession = await this.sessionRepository.findOne({
            where: {
                userId,
                refreshTokenHash: hashRefreshToken(refreshToken),
                expiresAt: MoreThan(new Date()),
            },
            relations: ['user'],
        });

        if (!validSession) {
            throw new UnauthorizedException('Недійсний або протухлий refresh token');
        }

        // A refresh token never turns into a token of the other account kind.
        const user = validSession.user;
        const ok = kind === 'staff' ? isStaffAccount(user) : isMemberAccount(user);
        if (!ok) throw new UnauthorizedException('Недійсний або протухлий refresh token');

        await this.sessionRepository.delete(validSession.id);
        return this.createSession(user);
    }

    /** The user id of a validly signed, unexpired refresh token; 401 otherwise. */
    private verifyRefreshToken(refreshToken: string): string {
        try {
            const payload = this.jwtService.verify<{ sub?: unknown }>(refreshToken, {
                secret: this.configService.get('JWT_REFRESH_SECRET'),
            });
            if (typeof payload.sub === 'string' && payload.sub.length > 0) return payload.sub;
        } catch {
            // fall through: bad signature, expired or malformed
        }
        throw new UnauthorizedException('Недійсний або протухлий refresh token');
    }

    async createSession(user: User) {
        const payload = {
            sub: user.id,
            email: user.email,
            role: user.role,
            ...(isStaffAccount(user) && { kind: STAFF_TOKEN_KIND }),
        };

        const accessToken = this.jwtService.sign(payload);
        // jti makes every refresh token unique, also two sessions created in the same second.
        const refreshToken = this.jwtService.sign({ ...payload, jti: randomUUID() }, {
            secret: this.configService.get('JWT_REFRESH_SECRET'),
            expiresIn: this.configService.get('JWT_REFRESH_EXPIRATION'),
        });

        const refreshTokenHash = hashRefreshToken(refreshToken);

        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 7);

        const session = this.sessionRepository.create({
            userId: user.id,
            refreshTokenHash,
            expiresAt,
        });
        await this.sessionRepository.save(session);

        return { access_token: accessToken, refresh_token: refreshToken };
    }
}