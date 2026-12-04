import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('EventService', () => {
  let EventService;

  beforeEach(async () => {
    vi.resetModules();
    EventService = await import('../EventService.js');
  });

  it('delivers an event to its listeners', () => {
    const first = vi.fn();
    const second = vi.fn();
    EventService.on('ping', first);
    EventService.on('ping', second);

    EventService.emitLocal('ping', { value: 1 });

    expect(first).toHaveBeenCalledWith({ value: 1 });
    expect(second).toHaveBeenCalledWith({ value: 1 });
  });

  it('does not deliver other events', () => {
    const callback = vi.fn();
    EventService.on('ping', callback);

    EventService.emitLocal('pong');

    expect(callback).not.toHaveBeenCalled();
  });

  it('stops delivering after unsubscribe', () => {
    const callback = vi.fn();
    const unsubscribe = EventService.on('ping', callback);

    unsubscribe();
    EventService.emitLocal('ping');

    expect(callback).not.toHaveBeenCalled();
  });

  it('keeps delivering when a listener throws', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = vi.fn(() => {
      throw new Error('Listener error');
    });
    const good = vi.fn();
    EventService.on('ping', failing);
    EventService.on('ping', good);

    EventService.emitLocal('ping');

    expect(good).toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it('emits with no listeners', () => {
    expect(() => EventService.emitLocal('nobody')).not.toThrow();
  });
});
