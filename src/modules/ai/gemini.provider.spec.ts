import {
  BadGatewayException,
  GatewayTimeoutException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileState } from '@google/genai';
import { jest } from '@jest/globals';
import { CONTRACT_EXTRACTION_JSON_SCHEMA } from './dto/contract-extraction-response.dto.js';
import { CHAT_JSON_SCHEMA, GeminiProvider } from './gemini.provider.js';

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
  describe('generateAnswer', () => {
    const chatOutput = { answer: 'Có', found: true, citations: [] };
    const chatInput = {
      buffer: Buffer.from('%PDF-test'),
      mimeType: 'application/pdf' as const,
      displayName: 'contract',
      question: 'Thời hạn là bao lâu?',
      history: [{ role: 'USER' as const, content: 'Xin chào' }],
      context: { contract: { code: 'CTR-1' } },
    };

    it('keeps unsupported constraints out of the chat schema', () => {
      expect(JSON.stringify(CHAT_JSON_SCHEMA)).not.toMatch(/"(?:minLength|maxLength|maxItems)"/);
    });

    it('rejects chat when Gemini is not configured', async () => {
      await expect(
        new GeminiProvider(createConfig()).generateAnswer(chatInput),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('sends small documents inline with the chat model and never uploads them', async () => {
      const client = createClient();
      client.models.generateContent.mockResolvedValue({
        text: JSON.stringify(chatOutput),
        modelVersion: 'chat-model-001',
      });
      const provider = new GeminiProvider(
        createConfig({ GEMINI_MODEL: 'base-model', GEMINI_CHAT_MODEL: 'chat-model' }),
        client as never,
      );

      const result = await provider.generateAnswer(chatInput);

      expect(result).toEqual({ output: chatOutput, model: 'chat-model-001' });
      expect(client.files.upload).not.toHaveBeenCalled();
      expect(client.files.delete).not.toHaveBeenCalled();
      const request = client.models.generateContent.mock.calls[0]?.[0] as any;
      expect(request.model).toBe('chat-model');
      expect(request.config).toEqual(
        expect.objectContaining({
          responseMimeType: 'application/json',
          responseJsonSchema: CHAT_JSON_SCHEMA,
        }),
      );
      const parts = request.contents.parts;
      expect(parts[0].inlineData.mimeType).toBe('application/pdf');
      expect(parts[1].text).toContain('Thời hạn là bao lâu?');
      expect(parts[1].text).toContain('Người dùng: Xin chào');
    });

    it('uploads large documents and deletes the temporary file', async () => {
      const client = createClient();
      client.models.generateContent.mockResolvedValue({ text: JSON.stringify(chatOutput) });
      const provider = new GeminiProvider(createConfig(), client as never);

      await provider.generateAnswer({ ...chatInput, buffer: Buffer.alloc(9 * 1024 * 1024) });

      expect(client.files.upload).toHaveBeenCalledTimes(1);
      expect(client.files.delete).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'files/source-1' }),
      );
    });

    it('maps chat timeouts and invalid JSON to stable error codes', async () => {
      const client = createClient();
      const provider = new GeminiProvider(createConfig(), client as never);

      client.models.generateContent.mockRejectedValue(
        Object.assign(new Error('private detail'), { name: 'TimeoutError' }),
      );
      await expect(provider.generateAnswer(chatInput)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'AI_CHAT_TIMEOUT' }),
      });

      client.models.generateContent.mockRejectedValue(new Error('boom'));
      await expect(provider.generateAnswer(chatInput)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'AI_CHAT_UNAVAILABLE' }),
      });

      client.models.generateContent.mockResolvedValue({ text: 'not-json' });
      await expect(provider.generateAnswer(chatInput)).rejects.toBeInstanceOf(BadGatewayException);
    });
  });
});
