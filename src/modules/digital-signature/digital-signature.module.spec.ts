import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../../database/prisma.service.js';
import { DigitalSignatureModule } from './digital-signature.module.js';
import { LocalKeystoreProvider } from './providers/local-keystore.provider.js';
import { RemoteCAProvider } from './providers/remote-ca.provider.js';
import { SIGNING_PROVIDER, type SigningProvider } from './signing-provider.interface.js';

@Global()
@Module({
  providers: [{ provide: PrismaService, useValue: {} }],
  exports: [PrismaService],
})
class TestPrismaModule {}

async function resolveProvider(signingProvider?: string): Promise<SigningProvider> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => (signingProvider ? { SIGNING_PROVIDER: signingProvider } : {})],
      }),
      TestPrismaModule,
      DigitalSignatureModule,
    ],
  }).compile();
  const provider = moduleRef.get<SigningProvider>(SIGNING_PROVIDER);
  await moduleRef.close();
  return provider;
}

describe('DigitalSignatureModule', () => {
  it('binds the internal demo CA provider by default', async () => {
    expect(await resolveProvider()).toBeInstanceOf(LocalKeystoreProvider);
  });

  it('switches to the remote CA provider through SIGNING_PROVIDER only', async () => {
    const provider = await resolveProvider('remote-ca');
    expect(provider).toBeInstanceOf(RemoteCAProvider);
    await expect(provider.getCredentialInfo('any')).rejects.toMatchObject({
      response: { code: 'REMOTE_CA_NOT_IMPLEMENTED' },
    });
  });
});
