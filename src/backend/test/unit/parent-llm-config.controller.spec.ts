import { ForbiddenException, HttpException } from '@nestjs/common';
import { ParentLlmConfigController } from '../../src/modules/parent-llm-config/parent-llm-config.controller';

describe('ParentLlmConfigController', () => {
  const service = {
    getView: jest.fn(),
    save: jest.fn(),
    remove: jest.fn(),
    testConnection: jest.fn(),
  };
  let controller: ParentLlmConfigController;

  const parentReq = { user: { sub: 7, type: 'parent' } };

  beforeEach(() => {
    jest.resetAllMocks();
    controller = new ParentLlmConfigController(service as any);
  });

  it('GET binds to the authenticated parent id', async () => {
    service.getView.mockResolvedValue({ configured: false });

    await expect(controller.get(parentReq)).resolves.toEqual({ configured: false });
    expect(service.getView).toHaveBeenCalledWith(7);
  });

  it('rejects non-parent callers on every endpoint', async () => {
    const childReq = { user: { sub: 9, type: 'child' } };
    await expect(controller.get(childReq)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.save(childReq, {})).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.remove(childReq)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.test(childReq, {})).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.getView).not.toHaveBeenCalled();
    expect(service.save).not.toHaveBeenCalled();
    expect(service.remove).not.toHaveBeenCalled();
    expect(service.testConnection).not.toHaveBeenCalled();
  });

  it('PUT binds to the authenticated parent and rejects foreign parentId', async () => {
    service.save.mockResolvedValue({ configured: true });

    await controller.save(parentReq, {
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      parentId: 7,
    });
    expect(service.save).toHaveBeenCalledWith(7, expect.objectContaining({ model: 'gpt-4o-mini' }));

    await expect(
      controller.save(parentReq, { baseUrl: 'https://x.com', model: 'm', parentId: 8 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('DELETE only removes the authenticated parent config', async () => {
    service.remove.mockResolvedValue({ deleted: true });
    await expect(controller.remove(parentReq)).resolves.toEqual({ deleted: true });
    expect(service.remove).toHaveBeenCalledWith(7);
  });

  it('POST /test rejects foreign parentId and rate-limits per parent', async () => {
    service.testConnection.mockResolvedValue({ success: true, message: 'ok', latencyMs: 10 });

    await expect(
      controller.test(parentReq, { parentId: 8, baseUrl: 'https://api.example.com' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    for (let i = 0; i < 5; i++) {
      await expect(
        controller.test(parentReq, { baseUrl: 'https://api.example.com' }),
      ).resolves.toMatchObject({ success: true });
    }
    await expect(
      controller.test(parentReq, { baseUrl: 'https://api.example.com' }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(service.testConnection).toHaveBeenCalledTimes(5);
  });
});
