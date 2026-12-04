/**
 * The ring protocol on the native build (dsp/tests/native/rings.cpp), with ASan and UBSan when it
 * was built with them (`npm run build:dsp -- native`): seeded random sequences, a simulated reader
 * that poisons what may not be read. Runs only once that build is there; a sanitizer finding or a
 * broken invariant makes the program fail. RINGS_NATIVE_SEQUENCES sets how many (500 by default).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const program = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'build',
  'native-rings'
);
const SEQUENCES = process.env.RINGS_NATIVE_SEQUENCES ?? '500';

describe('rings on the native build', () => {
  it.runIf(existsSync(program))(
    `keeps its invariants over ${SEQUENCES} seeded sequences`,
    { timeout: 600000 },
    () => {
      const report = execFileSync(program, [SEQUENCES], { encoding: 'utf8' });

      expect(report).toMatch(new RegExp(`^native-rings: ${SEQUENCES} sequences`));
    }
  );
});
