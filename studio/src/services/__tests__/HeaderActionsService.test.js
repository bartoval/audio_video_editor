import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api', () => ({ backup: vi.fn(async () => ({ success: true })) }));
vi.mock('../../project', () => ({
  project: { getProject: vi.fn(), markSaved: vi.fn(), revision: vi.fn(() => 7) }
}));
vi.mock('../../lib', () => ({ MasterClock: { getDuration: () => 12 } }));
vi.mock('../local/LocalExport', () => ({
  exportProject: vi.fn(),
  discardExport: vi.fn(async () => {})
}));

const { default: HeaderActionsService } = await import('../HeaderActionsService');
const api = await import('../api');
const { project: projectStore } = await import('../../project');
const LocalExport = await import('../local/LocalExport');

describe('HeaderActionsService.save', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves the project document of the project store', async () => {
    const saved = { clips: {} };
    projectStore.getProject.mockReturnValue(saved);

    expect(await HeaderActionsService.save()).toEqual({ success: true });
    expect(api.backup).toHaveBeenCalledWith(saved);
    // The revision read with the document, whatever changes came while it was written
    expect(projectStore.markSaved).toHaveBeenCalledWith(7);
  });

  it('reports why saving failed, without the "Error:" prefix', async () => {
    projectStore.getProject.mockReturnValue({});
    api.backup.mockRejectedValue(new Error('The device storage is full.'));

    expect(await HeaderActionsService.save()).toEqual({
      success: false,
      error: 'The device storage is full.'
    });
  });
});

describe('HeaderActionsService.preview', () => {
  const project = { clips: {}, video: { duration: 12, displayAspectRatio: '16:9' } };

  beforeEach(() => {
    vi.clearAllMocks();
    projectStore.getProject.mockReturnValue(project);
  });

  it('exports the open project on this device, with its video when it has one', async () => {
    LocalExport.exportProject.mockResolvedValue({
      url: 'blob:export',
      filename: 'export.mp4',
      type: 'video'
    });

    expect(await HeaderActionsService.preview()).toEqual({
      success: true,
      url: 'blob:export',
      filename: 'export.mp4',
      type: 'video'
    });
    expect(LocalExport.exportProject).toHaveBeenCalledWith({
      project,
      duration: 12,
      withVideo: true,
      signal: expect.any(AbortSignal)
    });
  });

  it('stops the export when its preview is closed, and says it was cancelled', async () => {
    LocalExport.exportProject.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    );

    const running = HeaderActionsService.preview();
    await HeaderActionsService.closePreview();

    expect(await running).toEqual({ success: false, cancelled: true });
    expect(LocalExport.discardExport).toHaveBeenCalled();
  });

  it('exports the mix alone for a project without video', async () => {
    projectStore.getProject.mockReturnValue({ ...project, video: null });
    LocalExport.exportProject.mockResolvedValue({
      url: 'blob:x',
      filename: 'export.wav',
      type: 'audio'
    });

    await HeaderActionsService.preview();

    expect(LocalExport.exportProject).toHaveBeenCalledWith(
      expect.objectContaining({ withVideo: false })
    );
  });

  it('reports why the export failed', async () => {
    LocalExport.exportProject.mockRejectedValue(new Error('The video file is not on this device.'));

    expect(await HeaderActionsService.preview()).toEqual({
      success: false,
      error: 'The video file is not on this device.'
    });
  });

  it('drops the export file when the preview closes', async () => {
    await HeaderActionsService.closePreview();

    expect(LocalExport.discardExport).toHaveBeenCalled();
  });
});
