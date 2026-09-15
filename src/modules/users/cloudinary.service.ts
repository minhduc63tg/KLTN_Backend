import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, type UploadApiOptions, type UploadApiResponse } from 'cloudinary';
import 'multer';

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
    const client = this.getClient();
    return new Promise((resolve, reject) => {
      const upload = client.uploader.upload_stream(options, (error, result) => {
        if (error || !result) {
          reject(error ?? new Error('Cloudinary did not return an upload result.'));
          return;
        }
        resolve(result);
      });
      upload.end(file.buffer);
    });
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

    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret });
    return cloudinary;
  }
}
