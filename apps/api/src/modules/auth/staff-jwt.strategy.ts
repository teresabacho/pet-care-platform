import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { isStaffAccount } from './account';

export const STAFF_JWT = 'staff-jwt';

/** Staff tokens ([L]): only a staff account passes, members get 403. Read from the DB each request. */
@Injectable()
export class StaffJwtStrategy extends PassportStrategy(Strategy, STAFF_JWT) {
    constructor(
        config: ConfigService,
        @InjectRepository(User) private readonly users: Repository<User>,
    ) {
        super({
            jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
            secretOrKey: config.get('JWT_ACCESS_SECRET'),
        });
    }

    async validate(payload: { sub: string }): Promise<User> {
        const user = await this.users.findOne({ where: { id: payload.sub } });
        if (!user) throw new UnauthorizedException();
        if (!isStaffAccount(user)) throw new ForbiddenException('Доступ лише для адміністрації платформи');
        return user;
    }
}
