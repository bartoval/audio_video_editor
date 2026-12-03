import { describe, it, expect, vi, beforeEach } from 'vitest';
import Volume from '../Volume.js';

describe('Volume', () => {
  let volume;
  /** The context the nodes are made in */
  let context;
  /** Envelope node (created first) */
  let mockGainNode;
  /** Clip gain node, after the envelope */
  let masterNode;

  const makeGain = () => ({
    gain: {
      value: 1,
      setValueCurveAtTime: vi.fn(),
      cancelScheduledValues: vi.fn()
    },
    connect: vi.fn(),
    disconnect: vi.fn()
  });

  beforeEach(() => {
    mockGainNode = makeGain();
    masterNode = makeGain();
    const nodes = [mockGainNode, masterNode];

    context = {
      createGain: vi.fn(() => nodes.shift() || makeGain())
    };

    volume = new Volume();
  });

  describe('initialization', () => {
    it('initializes with default value of 1.0 (100% in DAW-style)', () => {
      expect(volume.defaultValue).toBe(1.0);
    });

    it('starts with null node', () => {
      expect(volume.getNode()).toBe(null);
    });

    it('starts with empty volume data', () => {
      expect(volume.getVolumeData()).toEqual([]);
    });

    it('starts with master gain of 1', () => {
      expect(volume.getMasterGain()).toBe(1);
    });

    it('accepts config with volumeData', () => {
      const volumeData = [{ startTime: 0, durationTime: 1, data: {} }];
      const vol = new Volume({ volumeData });
      expect(vol.getVolumeData()).toEqual(volumeData);
    });

    it('accepts config with gain', () => {
      const vol = new Volume({ gain: 0.5 });
      expect(vol.getMasterGain()).toBe(0.5);
    });
  });

  describe('node management', () => {
    it('creates gain node', () => {
      const result = volume.createNode(context);
      expect(result).toBe(true);
      expect(context.createGain).toHaveBeenCalled();
      expect(volume.getNode()).toBe(mockGainNode);
    });

    it('removes gain node', () => {
      volume.createNode(context);
      const result = volume.removeNode();
      expect(result).toBe(true);
      expect(volume.getNode()).toBe(null);
    });

    it('chains the envelope into the clip gain', () => {
      volume.createNode(context);
      expect(mockGainNode.connect).toHaveBeenCalledWith(masterNode);
    });

    it('connects the clip gain to the destination', () => {
      volume.createNode(context);
      const destination = {};
      const result = volume.connectNode(destination);
      expect(result).toBe(true);
      expect(masterNode.connect).toHaveBeenCalledWith(destination);
    });

    it('disconnects from destination', () => {
      volume.createNode(context);
      const result = volume.disconnectNode('dest');
      expect(result).toBe(true);
      expect(masterNode.disconnect).toHaveBeenCalledWith('dest');
    });
  });

  describe('setVolumeData', () => {
    it('stores volume data', () => {
      const volumeData = [
        { startTime: 0, durationTime: 1, data: { values: [1, 0.5], times: [0, 0.5] } }
      ];
      volume.setVolumeData(volumeData);
      expect(volume.getVolumeData().length).toBe(1);
    });

    it('returns true', () => {
      const result = volume.setVolumeData([]);
      expect(result).toBe(true);
    });

    it('applies gain when node exists', () => {
      volume.createNode(context);
      const volumeData = [
        { startTime: 0, durationTime: 1, data: { values: [1, 0.5], times: [0, 0.5] } }
      ];
      volume.setVolumeData(volumeData);
      expect(mockGainNode.gain.cancelScheduledValues).toHaveBeenCalled();
    });
  });

  describe('setMasterGain', () => {
    it('stores master gain value', () => {
      volume.setMasterGain(1.5);
      expect(volume.getMasterGain()).toBe(1.5);
    });

    it('updates the clip gain node when it exists', () => {
      volume.createNode(context);
      volume.setMasterGain(1.5);
      expect(masterNode.gain.value).toBe(1.5);
    });

    it('applies a gain set before playback when the nodes are created (mute)', () => {
      volume.setMasterGain(0);
      volume.createNode(context);
      expect(masterNode.gain.value).toBe(0);
    });

    it('is not overwritten when playback starts the envelope', () => {
      volume.setMasterGain(0);
      volume.createNode(context);
      volume.setGain(0, 0);
      expect(mockGainNode.gain.value).toBe(1);
      expect(masterNode.gain.value).toBe(0);
    });
  });

  describe('setGain', () => {
    beforeEach(() => {
      volume.createNode(context);
    });

    it('returns true', () => {
      const result = volume.setGain(0, 0);
      expect(result).toBe(true);
    });

    it('sets default value when no volume data', () => {
      volume.setGain(0, 0);
      expect(mockGainNode.gain.value).toBe(1.0);
    });

    it('applies volume curve when data exists', () => {
      const volumeData = [
        {
          startTime: 0,
          durationTime: 1,
          data: { values: new Float32Array([1, 0.5, 0.8]), times: [0, 0.5, 1] }
        }
      ];
      volume.setVolumeData(volumeData, 0, 0);
      expect(mockGainNode.gain.setValueCurveAtTime).toHaveBeenCalled();
    });
  });
});
