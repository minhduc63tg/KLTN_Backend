import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, type UploadApiOptions, type UploadApiResponse } from 'cloudinary';
import 'multer';

const MAX_STORED_DOCUMENT_BYTES = 20 * 1024 * 1024;
const MAX_STORED_SIGNATURE_BYTES = 5 * 1024 * 1024;

@Injectable()
export class CloudinaryService {
  constructor(@Optional() private readonly configService?: ConfigService) {}

  async uploadProfileImage(file: Express.Multer.File): Promise<UploadApiResponse> {
    return this.upload(file, {
      folder: 'KLTN/profiles',
      resource_type: 'image',
      transformation: [{ width: 512, height: 512, crop: 'fill', gravity: 'face' }],
    });
  }

  async uploadContractVersion(file: Express.Multer.File): Promise<UploadApiResponse> {
    return this.uploadDocument(file, 'KLTN/contracts');
  }

  async uploadAppendix(file: Express.Multer.File): Promise<UploadApiResponse> {
    return this.uploadDocument(file, 'KLTN/appendices');
  }

  async uploadSignatureImage(file: Express.Multer.File): Promise<UploadApiResponse> {
    return this.upload(file, {
      folder: 'KLTN/signatures',
      resource_type: 'image',
    });
  }

  async uploadFinalArtifact(buffer: Buffer, fileName: string): Promise<UploadApiResponse> {
    return this.uploadBuffer(buffer, {
      folder: 'KLTN/final-artifacts',
      resource_type: 'raw',
      use_filename: true,
      unique_filename: true,
      filename_override: fileName,
    });
  }

  downloadDocument(publicId: string): Promise<Buffer> {
    return this.downloadResource(publicId, 'raw', MAX_STORED_DOCUMENT_BYTES);
  }

  downloadFinalArtifact(publicId: string): Promise<Buffer> {
    return this.downloadResource(publicId, 'raw', 50 * 1024 * 1024);
  }

  downloadSignatureImage(publicId: string): Promise<Buffer> {
    return this.downloadResource(publicId, 'image', MAX_STORED_SIGNATURE_BYTES);
  }

  async deleteImage(publicId: string): Promise<void> {
    await this.deleteResource(publicId, 'image');
  }

  async deleteSignatureImage(publicId: string): Promise<void> {
    await this.deleteResource(publicId, 'image');
  }

  async deleteDocument(publicId: string): Promise<void> {
    await this.deleteResource(publicId, 'raw');
  }

  private uploadDocument(file: Express.Multer.File, folder: string): Promise<UploadApiResponse> {
    return this.upload(file, {
      folder,
      resource_type: 'raw',
      use_filename: true,
      unique_filename: true,
      filename_override: file.originalname,
    });
  }

  private async upload(
    file: Express.Multer.File,
    options: UploadApiOptions,
  ): Promise<UploadApiResponse> {
    return this.uploadBuffer(file.buffer, options);
  }

  private async uploadBuffer(
    buffer: Buffer,
    options: UploadApiOptions,
  ): Promise<UploadApiResponse> {
    const client = this.getClient();
    return new Promise((resolve, reject) => {
      const upload = client.uploader.upload_stream(options, (error, result) => {
        if (error || !result) {
          reject(error ?? new Error('Cloudinary did not return an upload result.'));
          return;
        }
        resolve(result);
      });
      upload.end(buffer);
    });
  }

  private async downloadResource(
    publicId: string,
    resourceType: 'image' | 'raw',
    maxBytes: number,
  ): Promise<Buffer> {
    const client = this.getClient();
    const url = client.url(publicId, {
      resource_type: resourceType,
      type: 'upload',
      secure: true,
    });

    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Cloudinary returned HTTP ${response.status}.`);
      const contentLength = Number(response.headers.get('content-length') ?? 0);
      if (contentLength > maxBytes) throw new Error('Stored Cloudinary resource is too large.');
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length === 0 || buffer.length > maxBytes) {
        throw new Error('Stored Cloudinary resource has an invalid size.');
      }
      return buffer;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown Cloudinary download error.';
      throw new ServiceUnavailableException({
        message: 'The stored signing resource could not be downloaded.',
        code: 'STORED_RESOURCE_DOWNLOAD_FAILED',
        detail: message.slice(0, 500),
      });
    }
  }

  private async deleteResource(publicId: string, resourceType: 'image' | 'raw'): Promise<void> {
    const result = await this.getClient().uploader.destroy(publicId, {
      resource_type: resourceType,
      invalidate: true,
    });
    if (result.result !== 'ok' && result.result !== 'not found') {
      throw new Error(`Cloudinary could not delete the resource: ${result.result}`);
    }
  }

  private getClient(): typeof cloudinary {
    const cloudName = this.configService?.get<string>('CLOUD_NAME');
    const apiKey = this.configService?.get<string>('CLOUD_API_KEY');
    const apiSecret = this.configService?.get<string>('CLOUD_API_SECRET');
    if (!cloudName || !apiKey || !apiSecret) {
      throw new ServiceUnavailableException('Cloudinary image storage is not configured.');
    }

    cloudinary.config({
      cloud_name: cloudName,
      api_key: apiKey,
      api_secret: apiSecret,
    });
    return cloudinary;
  }
}
