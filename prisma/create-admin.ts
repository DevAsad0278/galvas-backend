import { PrismaClient, UserStatus } from '@prisma/client';
import * as argon2 from 'argon2';

const prisma = new PrismaClient();

function readArgOrEnv(flag: string, envKey: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return process.env[envKey];
}

async function main() {
  const rawEmail = readArgOrEnv('--email', 'ADMIN_EMAIL');
  const password = readArgOrEnv('--password', 'ADMIN_PASSWORD');
  const displayName = readArgOrEnv('--name', 'ADMIN_NAME') ?? 'Company Admin';

  if (!rawEmail || !password) {
    throw new Error(
      'ADMIN_EMAIL and ADMIN_PASSWORD (or --email and --password) are required.',
    );
  }

  const email = rawEmail.trim().toLowerCase();
  if (password.length < 8) {
    throw new Error('Admin password must be at least 8 characters long.');
  }

  const adminRole = await prisma.role.findUnique({
    where: { code: 'COMPANY_ADMIN' },
  });
  if (!adminRole) {
    throw new Error(
      'COMPANY_ADMIN role not found. Run `npm run setup:system` before creating the admin.',
    );
  }

  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });

  const user = await prisma.user.upsert({
    where: { email },
    update: {
      passwordHash,
      displayName: displayName.trim(),
      status: UserStatus.ACTIVE,
    },
    create: {
      email,
      passwordHash,
      displayName: displayName.trim(),
      status: UserStatus.ACTIVE,
    },
  });

  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: user.id, roleId: adminRole.id } },
    update: {},
    create: { userId: user.id, roleId: adminRole.id },
  });

  console.log(`Company Admin configured cleanly for: ${user.email} (${user.id})`);
}

main()
  .catch((err) => {
    console.error('Admin setup failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
