import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { MEDIA_DIR, media } from './media.mjs';

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args]);

/** Generate the test video and song once; later runs reuse them. */
export default function globalSetup() {
  mkdirSync(MEDIA_DIR, { recursive: true });

  if (!existsSync(media.video)) {
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=25:duration=20',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=20',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      media.video
    );
  }

  if (!existsSync(media.audio)) {
    ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=220:duration=12', '-af', 'volume=0.5', media.audio);
  }
}
