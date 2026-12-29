import { ForbiddenException } from '@nestjs/common';
import { SseController } from '../../src/modules/sse/sse.controller';
import { Subject } from 'rxjs';

describe('SseController', () => {
  let subject: Subject<any>;
  const sseService = {
    addClient: jest.fn(),
    removeClient: jest.fn(),
  };
  const usersService = {
    canAccessChild: jest.fn(),
  };

  let controller: SseController;
  let mockReq: any;
  let mockRes: any;
  let closeHandler: (() => void) | null;

  beforeEach(() => {
    jest.clearAllMocks();
    closeHandler = null;
    subject = new Subject<any>();
    sseService.addClient.mockReturnValue(subject);
    usersService.canAccessChild.mockResolvedValue(true);
    controller = new SseController(sseService as any, usersService as any);

    mockReq = {
      user: { sub: 5, type: 'child' },
      on: jest.fn((event: string, handler: () => void) => {
        if (event === 'close') closeHandler = handler;
      }),
    };

    mockRes = {
      setHeader: jest.fn(),
      flushHeaders: jest.fn(),
      write: jest.fn(),
      end: jest.fn(),
    };
  });

  describe('GET /sse/subscribe/:userId', () => {
    it('should set SSE headers', async () => {
      await controller.subscribe('5', mockReq, mockRes);

      expect(mockRes.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream');
      expect(mockRes.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache');
      expect(mockRes.setHeader).toHaveBeenCalledWith('Connection', 'keep-alive');
      expect(mockRes.setHeader).toHaveBeenCalledWith('X-Accel-Buffering', 'no');
      expect(mockRes.flushHeaders).toHaveBeenCalled();
    });

    it('should add client with numeric userId', async () => {
      mockReq.user = { sub: 42, type: 'child' };
      await controller.subscribe('42', mockReq, mockRes);

      expect(usersService.canAccessChild).toHaveBeenCalledWith(42, 'child', 42);
      expect(sseService.addClient).toHaveBeenCalledWith(42);
    });

    it('should allow a parent to subscribe to their child', async () => {
      mockReq.user = { sub: 1, type: 'parent' };

      await controller.subscribe('2', mockReq, mockRes);

      expect(usersService.canAccessChild).toHaveBeenCalledWith(1, 'parent', 2);
      expect(sseService.addClient).toHaveBeenCalledWith(2);
    });

    it('should reject subscribing to another subject', async () => {
      mockReq.user = { sub: 5, type: 'child' };
      usersService.canAccessChild.mockResolvedValue(false);

      await expect(controller.subscribe('2', mockReq, mockRes)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(sseService.addClient).not.toHaveBeenCalled();
      expect(mockRes.setHeader).not.toHaveBeenCalled();
      expect(mockRes.flushHeaders).not.toHaveBeenCalled();
    });

    it('should reject invalid userId before opening the stream', async () => {
      await expect(controller.subscribe('not-a-number', mockReq, mockRes)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(usersService.canAccessChild).not.toHaveBeenCalled();
      expect(sseService.addClient).not.toHaveBeenCalled();
    });

    it('should send initial heartbeat', async () => {
      await controller.subscribe('5', mockReq, mockRes);

      expect(mockRes.write).toHaveBeenCalledWith(expect.stringContaining('"type":"heartbeat"'));
    });

    it('should write events to response when subject emits', async () => {
      await controller.subscribe('5', mockReq, mockRes);

      const event = { type: 'notification', data: { message: 'test' } };
      subject.next(event);

      expect(mockRes.write).toHaveBeenCalledWith(`data: ${JSON.stringify(event)}\n\n`);
    });

    it('should end response when subject completes', async () => {
      await controller.subscribe('5', mockReq, mockRes);

      subject.complete();

      expect(mockRes.end).toHaveBeenCalled();
    });

    it('should register close handler on request', async () => {
      await controller.subscribe('5', mockReq, mockRes);

      expect(mockReq.on).toHaveBeenCalledWith('close', expect.any(Function));
    });

    it('should remove client on request close', async () => {
      await controller.subscribe('5', mockReq, mockRes);

      // Simulate client disconnect
      closeHandler?.();

      expect(sseService.removeClient).toHaveBeenCalledWith(5);
    });
  });
});
