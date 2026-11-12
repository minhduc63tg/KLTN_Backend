import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CaDemoService } from './pki/ca-demo.service.js';

@ApiTags('PKI')
@Controller('pki')
export class PkiController {
  constructor(private readonly caDemo: CaDemoService) {}

  @Get('root-ca.crt')
  @Header('Content-Type', 'application/x-pem-file')
  @Header('Content-Disposition', 'attachment; filename="kltn-demo-root-ca.crt"')
  @ApiOperation({
    summary: 'Download the internal demo CA root certificate',
    description:
      'Import this certificate as a trusted root in a PDF reader to validate signatures made with certificates issued by the internal demo CA.',
  })
  @ApiOkResponse({ description: 'PEM-encoded X.509 root certificate.' })
  getRootCertificate(): string {
    return this.caDemo.getRootCertificatePem();
  }
}
