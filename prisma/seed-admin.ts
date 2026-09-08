import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { hash } from 'argon2';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { UserRole } from '../src/generated/prisma/enums.js';
import { PASSWORD_HASH_OPTIONS } from '../src/modules/auth/password.service.js';

function requireEnvironmentVariable(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be set before running admin:seed.`);
  }
  return value;
}

async function seedAdmin(): Promise<void> {
  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DIRECT_URL or DATABASE_URL must be set before running admin:seed.');
  }

  const email = requireEnvironmentVariable('ADMIN_BOOTSTRAP_EMAIL').toLowerCase();
  const password = requireEnvironmentVariable('ADMIN_BOOTSTRAP_PASSWORD');
  const fullName = requireEnvironmentVariable('ADMIN_BOOTSTRAP_FULL_NAME');
  if (password.length < 12 || password.length > 128) {
    throw new Error('ADMIN_BOOTSTRAP_PASSWORD must contain between 12 and 128 characters.');
  }

  const adapter = new PrismaPg({ connectionString });
  const prisma = new PrismaClient({ adapter });

  try {
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      await prisma.user.update({
        where: { id: existingUser.id },
        data: { role: UserRole.ADMIN },
      });
    } else {
      await prisma.user.create({
        data: {
          email,
          fullName,
          role: UserRole.ADMIN,
          emailVerifiedAt: new Date(),
          passwordHash: await hash(password, PASSWORD_HASH_OPTIONS),
        },
      });
    }

    process.stdout.write('Administrator account is ready.\n');
  } finally {
    await prisma.$disconnect();
  }
}

await seedAdmin();
