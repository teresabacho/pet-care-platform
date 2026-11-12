import { Body, Controller, Get, Param, Post, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { StaffAccountDto, StaffInviteInfoDto } from '@pet-care/shared';
import { AuthService } from '../auth/auth.service';
import { LoginDto } from '../auth/dto/login.dto';
import { RefreshDto } from '../auth/dto/refresh.dto';
import { User } from '../auth/entities/user.entity';
import { StaffAuthGuard } from '../auth/guards/staff-auth.guard';
import { AcceptInviteDto, InviteTokenParam } from './dto/admin.dto';
import { StaffAccountsService } from './staff-accounts.service';

type Tokens = { access_token: string; refresh_token: string };

/** Sign-in for staff accounts and the invite page ([L]). Members cannot sign in here. */
@ApiTags('admin')
@Controller('admin')
export class AdminAuthController {
    constructor(
        private readonly auth: AuthService,
        private readonly staff: StaffAccountsService,
    ) {}

    @Post('auth/login')
    @ApiOperation({ summary: 'Вхід адміністрації (лише акаунти адміністрації)' })
    @ApiResponse({ status: 201, description: 'access та refresh токени' })
    @ApiResponse({ status: 401, description: 'Невірний email або пароль (також для звичайних акаунтів)' })
    login(@Body() dto: LoginDto): Promise<Tokens> {
        return this.auth.loginStaff(dto);
    }

    @Post('auth/refresh')
    @ApiOperation({ summary: 'Оновити токени акаунта адміністрації' })
    @ApiResponse({ status: 201, description: 'Нові токени' })
    @ApiResponse({ status: 401, description: 'Недійсний refresh token' })
    refresh(@Body() dto: RefreshDto): Promise<Tokens> {
        return this.auth.refresh(dto.refresh_token, 'staff');
    }

    @Get('auth/me')
    @UseGuards(StaffAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Поточний акаунт адміністрації' })
    @ApiResponse({ status: 200, description: 'Акаунт' })
    @ApiResponse({ status: 403, description: 'Це не акаунт адміністрації' })
    me(@Request() req: { user: User }): StaffAccountDto {
        return this.staff.toDto(req.user);
    }

    @Get('invites/:token')
    @ApiOperation({ summary: 'Дані запрошення (e-mail, роль, до коли діє)' })
    @ApiResponse({ status: 200, description: 'Запрошення дійсне' })
    @ApiResponse({ status: 404, description: 'Недійсне, використане або застаріле' })
    inviteInfo(@Param() p: InviteTokenParam): Promise<StaffInviteInfoDto> {
        return this.staff.inviteInfo(p.token);
    }

    @Post('invites/:token/accept')
    @ApiOperation({ summary: 'Встановити пароль за запрошенням (одноразово) і увійти' })
    @ApiResponse({ status: 201, description: 'Пароль встановлено, токени' })
    @ApiResponse({ status: 400, description: 'Пароль не відповідає правилам' })
    @ApiResponse({ status: 404, description: 'Недійсне, використане або застаріле запрошення' })
    async accept(@Param() p: InviteTokenParam, @Body() dto: AcceptInviteDto): Promise<Tokens> {
        const user = await this.staff.accept(p.token, dto.password);
        return this.auth.createSession(user);
    }
}
