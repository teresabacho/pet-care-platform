import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { isMemberAccount, isStaffAccount } from './account';

/**
 * Member tokens (owners / caretakers). A staff account is refused here with 403, so every
 * owner / caretaker endpoint (all of them use JwtAuthGuard) is closed to admins ([L]).
 * The account kind is read from the DB on every request, so a change takes effect at once.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
    constructor(
        private readonly configService: ConfigService,
        @InjectRepository(User)
        private readonly userRepository: Repository<User>,
    ) {
        super({
            jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
            secretOrKey: configService.get('JWT_ACCESS_SECRET'),
        });
    }

    async validate(payload: { sub: string; email: string; role: string }) {
        const user = await this.userRepository.findOne({
            where: { id: payload.sub },
            relations: ['caretakerProfile'],
        });
        if (!user) {
            throw new UnauthorizedException();
        }
        if (isStaffAccount(user)) {
            throw new ForbiddenException('Це акаунт адміністрації — він працює лише в адмін-панелі (/admin)');
        }
        if (!isMemberAccount(user)) throw new UnauthorizedException();
        return user;
    }
}
