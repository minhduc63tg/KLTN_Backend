import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';
import 'multer';
@Injectable()
export class CloudinaryService {
  constructor(@Optional() private readonly configService?: ConfigService) { }

  async uploadProfileImage(file: Express.Multer.File): Promise<UploadApiResponse> {
    return this.upload(file, 'KLTN/profiles');
  }

  async uploadContractVersion(file: Express.Multer.File): Promise<UploadApiResponse> {
    return this.upload(file, 'KLTN/contracts');
  }

  async uploadSignatureImage(file: Express.Multer.File): Promise<UploadApiResponse> {
    return this.upload(file, 'KLTN/signatures');
  }

  private async upload(file: Express.Multer.File, folder: string): Promise<UploadApiResponse> {
    const client = this.getClient();
    return new Promise((resolve, reject) => {
      const upload = client.uploader.upload_stream(
        {
          folder,
          resource_type: 'image',
          transformation: [{ width: 512, height: 512, crop: 'fill', gravity: 'face' }],
        },
        (error, result) => {
          if (error || !result) {
            reject(error ?? new Error('Cloudinary did not return an upload result.'));
            return;
          }
          resolve(result);
        },
      );
      upload.end(file.buffer);
    });
  }

  async deleteImage(publicId: string): Promise<void> {
    const result = await this.getClient().uploader.destroy(publicId, { resource_type: 'image' });
    if (result.result !== 'ok' && result.result !== 'not found') {
      throw new Error(`Cloudinary could not delete the previous image: ${result.result}`);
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