import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  InvitationDeliveryStatus,
  SignerStatus,
  type UserRole,
} from '../../generated/prisma/enums.js';
import type { ListUsersQueryDto } from './dto/list-users-query.dto.js';
import type { UpdateProfileDto } from './dto/update-profile.dto.js';
import { PaginatedUsersResponseDto, UserResponseDto } from './dto/user-response.dto.js';
import { CloudinaryService } from './cloudinary.service.js';

const publicUserSelect = {
  id: true,
  email: true,
  phone: true,
  avatarUrl: true,
  fullName: true,
  role: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinaryService: CloudinaryService,
  ) {}

  async findByEmailForAuthentication(email: string) {
    return this.prisma.user.findUnique({
      where: { email },
      select: {
        ...publicUserSelect,
        passwordHash: true,
        emailVerifiedAt: true,
      },
    });
  }

  async findRegistrationByEmail(email: string) {
    return this.prisma.user.findUnique({
      where: { email },
      select: {
        ...publicUserSelect,
        registrationOtpHash: true,
        registrationOtpExpiresAt: true,
        registrationOtpAttemptCount: true,
        emailVerifiedAt: true,
      },
    });
  }

  async saveRegistrationOtp(userId: string, otpHash: string, expiresAt: Date): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        registrationOtpHash: otpHash,
        registrationOtpExpiresAt: expiresAt,
        registrationOtpAttemptCount: 0,
      },
    });
  }

  async saveRegistrationOtpIfResendAllowed(
    userId: string,
    otpHash: string,
    expiresAt: Date,
    latestCooldownExpiry: Date,
  ): Promise<boolean> {
    const result = await this.prisma.user.updateMany({
      where: {
        id: userId,
        emailVerifiedAt: null,
        OR: [
          { registrationOtpExpiresAt: null },
          { registrationOtpExpiresAt: { lte: latestCooldownExpiry } },
        ],
      },
      data: {
        registrationOtpHash: otpHash,
        registrationOtpExpiresAt: expiresAt,
        registrationOtpAttemptCount: 0,
      },
    });

    return result.count === 1;
  }

  async clearRegistrationOtp(userId: string, otpHash: string): Promise<void> {
    await this.prisma.user.updateMany({
      where: {
        id: userId,
        emailVerifiedAt: null,
        registrationOtpHash: otpHash,
      },
      data: {
        registrationOtpHash: null,
        registrationOtpExpiresAt: null,
        registrationOtpAttemptCount: 0,
      },
    });
  }

  async incrementRegistrationOtpAttempt(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { registrationOtpAttemptCount: { increment: 1 } },
    });
  }

  async verifyRegistrationEmail(
    userId: string,
    email: string,
    otpHash: string,
    now: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (transaction) => {
      const result = await transaction.user.updateMany({
        where: {
          id: userId,
          emailVerifiedAt: null,
          registrationOtpHash: otpHash,
          registrationOtpExpiresAt: { gt: now },
        },
        data: {
          emailVerifiedAt: now,
          registrationOtpHash: null,
          registrationOtpExpiresAt: null,
          registrationOtpAttemptCount: 0,
        },
      });
      if (result.count !== 1) return false;
      await transaction.contractSigner.updateMany({
        where: {
          userId: null,
          email,
          status: {
            in: [SignerStatus.PENDING, SignerStatus.OTP_VERIFIED, SignerStatus.EXPIRED],
          },
        },
        data: {
          userId,
          status: SignerStatus.PENDING,
          invitationTokenHash: null,
          invitationExpiresAt: null,
          invitationDeliveryStatus: InvitationDeliveryStatus.NOT_REQUIRED,
          invitationDeliveryError: null,
          otpHash: null,
          otpExpiresAt: null,
          otpVerifiedAt: null,
          otpAttemptCount: 0,
          otpLastSentAt: null,
        },
      });
      return true;
    });
  }

  async deleteUnverifiedAccount(userId: string): Promise<void> {
    await this.prisma.user.deleteMany({
      where: { id: userId, emailVerifiedAt: null },
    });
  }

  async findPasswordById(id: string): Promise<{ passwordHash: string } | null> {
    return this.prisma.user.findUnique({
      where: { id },
      select: { passwordHash: true },
    });
  }

  async createAccount(input: {
    email: string;
    passwordHash: string;
    fullName: string;
    phone?: string;
  }): Promise<UserResponseDto> {
    const user = await this.prisma.user.create({
      data: input,
      select: publicUserSelect,
    });
    return UserResponseDto.fromRecord(user);
  }

  async findActiveSessionUser(
    userId: string,
    sessionId: string,
  ): Promise<AuthenticatedUser | null> {
    const session = await this.prisma.userSession.findFirst({
      where: {
        id: sessionId,
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: {
        id: true,
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
            role: true,
          },
        },
      },
    });

    if (!session) {
      return null;
    }

    return {
      ...session.user,
      sessionId: session.id,
    };
  }

  async getById(id: string): Promise<UserResponseDto> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: publicUserSelect,
    });

    if (!user) {
      throw new NotFoundException({
        message: 'User was not found.',
        code: 'USER_NOT_FOUND',
      });
    }

    return UserResponseDto.fromRecord(user);
  }

  async uploadAvatar(userId: string, file: Express.Multer.File): Promise<UserResponseDto> {
    const currentUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { avatarPublicId: true },
    });
    if (!currentUser) {
      throw new NotFoundException({ message: 'User was not found.', code: 'USER_NOT_FOUND' });
    }

    const uploaded = await this.cloudinaryService.uploadProfileImage(file);
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: uploaded.secure_url, avatarPublicId: uploaded.public_id },
      select: publicUserSelect,
    });

    if (currentUser.avatarPublicId && currentUser.avatarPublicId !== uploaded.public_id) {
      try {
        await this.cloudinaryService.deleteImage(currentUser.avatarPublicId);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown Cloudinary error.';
        console.warn(`Previous avatar cleanup failed for user ${userId}: ${message}`);
      }
    }

    return UserResponseDto.fromRecord(user);
  }

  async removeAvatar(userId: string): Promise<UserResponseDto> {
    const currentUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { avatarPublicId: true },
    });
    if (!currentUser) {
      throw new NotFoundException({ message: 'User was not found.', code: 'USER_NOT_FOUND' });
    }

    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: null, avatarPublicId: null },
      select: publicUserSelect,
    });

    if (currentUser.avatarPublicId) {
      try {
        await this.cloudinaryService.deleteImage(currentUser.avatarPublicId);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown Cloudinary error.';
        console.warn(`Avatar cleanup failed for user ${userId}: ${message}`);
      }
    }

    return UserResponseDto.fromRecord(user);
  }

  async updateProfile(id: string, dto: UpdateProfileDto): Promise<UserResponseDto> {
    if (dto.fullName === undefined && dto.phone === undefined) {
      throw new BadRequestException({
        message: 'At least one profile field must be provided.',
        code: 'NO_PROFILE_CHANGES',
      });
    }

    const user = await this.prisma.user.update({
      where: { id },
      data: {
        ...(dto.fullName !== undefined ? { fullName: dto.fullName.trim() } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone.trim() } : {}),
      },
      select: publicUserSelect,
    });

    return UserResponseDto.fromRecord(user);
  }

  async list(query: ListUsersQueryDto): Promise<PaginatedUsersResponseDto> {
    const search = query.search?.trim();
    const where = search
      ? {
          OR: [
            { email: { contains: search, mode: 'insensitive' as const } },
            { fullName: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {};
    const skip = (query.page - 1) * query.limit;
    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: publicUserSelect,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      data: users.map(UserResponseDto.fromRecord),
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    };
  }

  async updateRole(id: string, role: UserRole, actorId: string): Promise<UserResponseDto> {
    if (id === actorId) {
      throw new ForbiddenException({
        message: 'Administrators cannot change their own role.',
        code: 'SELF_ROLE_CHANGE_FORBIDDEN',
      });
    }

    await this.getById(id);
    const user = await this.prisma.user.update({
      where: { id },
      data: { role },
      select: publicUserSelect,
    });
    return UserResponseDto.fromRecord(user);
  }

  async updatePasswordAndRevokeSessions(userId: string, passwordHash: string): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { passwordHash },
      }),
      this.prisma.userSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      }),
    ]);
  }
}
