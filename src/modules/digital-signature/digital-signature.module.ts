import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PkiController } from './pki.controller.js';
import { CaDemoService } from './pki/ca-demo.service.js';
import { LocalKeystoreProvider } from './providers/local-keystore.provider.js';
import { RemoteCAProvider } from './providers/remote-ca.provider.js';
import { SIGNING_PROVIDER, type SigningProvider } from './signing-provider.interface.js';
import { TimestampService } from './tsa/timestamp.service.js';
import { PdfSignatureVerificationService } from './verify/pdf-signature-verification.service.js';

/**
 * Certificate-based PDF signing. SIGNING_PROVIDER is the only binding that decides who holds
 * the private key: SIGNING_PROVIDER=local (internal demo CA, default) or remote-ca.
 */
@Module({
  controllers: [PkiController],
  providers: [
    CaDemoService,
    TimestampService,
    PdfSignatureVerificationService,
    LocalKeystoreProvider,
    RemoteCAProvider,
    {
      provide: SIGNING_PROVIDER,
      inject: [ConfigService, LocalKeystoreProvider, RemoteCAProvider],
      useFactory: (
        config: ConfigService,
        local: LocalKeystoreProvider,
        remote: RemoteCAProvider,
      ): SigningProvider =>
        config.get<string>('SIGNING_PROVIDER') === 'remote-ca' ? remote : local,
    },
  ],
  exports: [SIGNING_PROVIDER, CaDemoService, TimestampService, PdfSignatureVerificationService],
})
export class DigitalSignatureModule {}
