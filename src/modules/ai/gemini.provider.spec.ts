import {
  BadGatewayException,
  GatewayTimeoutException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileState } from '@google/genai';
import { jest } from '@jest/globals';
import { CONTRACT_EXTRACTION_JSON_SCHEMA } from './dto/contract-extraction-response.dto.js';
import { GeminiProvider } from './gemini.provider.js';

describe('GeminiProvider', () => {
  const validOutput = { documentTitle: 'Service Agreement' };

  it('keeps unsupported and overly complex constraints out of the Gemini schema', () => {
    expect(JSON.stringify(CONTRACT_EXTRACTION_JSON_SCHEMA)).not.toMatch(
      /"(?:minLength|maxLength|maxItems)"/,
    );
  });

  function createConfig(values: Record<string, unknown> = {}): ConfigService {
    return {
      get: jest.fn((key: string) => values[key]),
    } as unknown as ConfigService;
  }

  function createClient() {
    return {
      files: {
        upload: jest.fn().mockResolvedValue({
          name: 'files/source-1',
          uri: 'https://generativelanguage.googleapis.com/files/source-1',
          mimeType: 'application/pdf',
          state: FileState.ACTIVE,
        }),
        get: jest.fn(),
        delete: jest.fn().mockResolvedValue({}),
      },
      models: {
        generateContent: jest.fn().mockResolvedValue({
          text: JSON.stringify(validOutput),
          modelVersion: 'gemini-2.5-flash-001',
        }),
      },
    };
  }

  it('rejects extraction when Gemini is not configured', async () => {
    const provider = new GeminiProvider(createConfig());

    await expect(
      provider.extractDocument(Buffer.from('%PDF-test'), 'application/pdf', 'source'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('uploads, extracts structured JSON, and deletes the temporary provider file', async () => {
    const client = createClient();
    const provider = new GeminiProvider(
      createConfig({ GEMINI_MODEL: 'gemini-2.5-flash', GEMINI_TIMEOUT_MS: 10_000 }),
      client as never,
    );

    const result = await provider.extractDocument(
      Buffer.from('%PDF-test'),
      'application/pdf',
      'contract-version-id',
    );

    expect(result).toEqual({ output: validOutput, model: 'gemini-2.5-flash-001' });
    expect(client.files.upload).toHaveBeenCalledWith(
      expect.objectContaining({
        file: expect.any(Blob),
        config: expect.objectContaining({
          mimeType: 'application/pdf',
          displayName: 'contract-version-id',
        }),
      }),
    );
    expect(client.models.generateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-2.5-flash',
        config: expect.objectContaining({
          responseMimeType: 'application/json',
          responseJsonSchema: expect.any(Object),
          temperature: 0,
        }),
      }),
    );
    expect(client.files.delete).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'files/source-1' }),
    );
  });

  it('rejects invalid provider JSON and still deletes the temporary file', async () => {
    const client = createClient();
    client.models.generateContent.mockResolvedValue({ text: 'not-json' });
    const provider = new GeminiProvider(createConfig(), client as never);

    await expect(
      provider.extractDocument(Buffer.from('%PDF-test'), 'application/pdf', 'source'),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(client.files.delete).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'files/source-1' }),
    );
  });

  it('maps provider timeouts without exposing provider internals', async () => {
    const client = createClient();
    client.models.generateContent.mockRejectedValue(
      Object.assign(new Error('private provider timeout detail'), { name: 'TimeoutError' }),
    );
    const provider = new GeminiProvider(createConfig(), client as never);

    await expect(
      provider.extractDocument(Buffer.from('%PDF-test'), 'application/pdf', 'source'),
    ).rejects.toBeInstanceOf(GatewayTimeoutException);
    expect(client.files.delete).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'files/source-1' }),
    );
  });
});
