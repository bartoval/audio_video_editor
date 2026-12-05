#!/usr/bin/env node
/**
 * Builds the two WASM modules of ADR 016 with wasi-sdk's clang. The built modules are committed;
 * CI builds them again and compares the bytes.
 * - The mixer (dsp/src) to src/lib/audio/mixer/mixer.wasm, freestanding: no libc, no WASI
 *   imports, only the memory it is given (shared).
 * - The import's resampler (dsp/src/resampler.cpp and the vendored r8brain-free-src) to
 *   src/lib/audio/resampler/resampler.wasm, with wasi-libc: its own memory, and WASI imports it
 *   never calls while it resamples.
 *
 *   npm run build:dsp            both WASM modules
 *   npm run build:dsp -- native  the same sources natively (g++ or clang++), with ASan and UBSan,
 *                                as dsp/build/native-fixture; `--no-sanitize` without them (the
 *                                sanitizers need the system's libasan and libubsan)
 *
 * wasi-sdk: WASI_SDK_PATH, else the pinned release in ~/.cache/wasi-sdk, downloaded and checked
 * against its SHA-256 the first time.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SDK_VERSION = '34.0';
const SDK_TAG = 'wasi-sdk-34';
const SDK_ARCHIVE = `wasi-sdk-${SDK_VERSION}-x86_64-linux`;
const SDK_SHA256 = 'b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'build');
const wasm = path.join(here, '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm');
const resamplerWasm = path.join(here, '..', 'src', 'lib', 'audio', 'resampler', 'resampler.wasm');
const sources = [
  'mixer.cpp',
  'loudness.cpp',
  'dynamics.cpp',
  'automation.cpp',
  'limiter.cpp',
  'exports.cpp',
  'fixture.cpp'
].map(name => path.join(here, 'src', name));

/** Flags shared by both builds: IEEE arithmetic only, no fused multiply-add, no exceptions */
const COMMON = [
  '-std=c++20',
  '-O2',
  '-ffp-contract=off',
  '-fno-math-errno',
  '-fno-exceptions',
  '-fno-rtti'
];

/** wasi-sdk's directory: the pinned release, fetched once */
function sdk() {
  if (process.env.WASI_SDK_PATH) return process.env.WASI_SDK_PATH;
  const cache = path.join(os.homedir(), '.cache', 'wasi-sdk');
  const dir = path.join(cache, SDK_ARCHIVE);
  if (existsSync(path.join(dir, 'bin', 'clang++'))) return dir;

  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('Set WASI_SDK_PATH: the pinned download is for x86_64 Linux');
  }
  mkdirSync(cache, { recursive: true });
  const archive = path.join(cache, `${SDK_ARCHIVE}.tar.gz`);
  const url = `https://github.com/WebAssembly/wasi-sdk/releases/download/${SDK_TAG}/${SDK_ARCHIVE}.tar.gz`;
  console.log(`Downloading ${url}`);
  execFileSync('curl', ['-sSfL', '-o', archive, url], { stdio: 'inherit' });
  const sha = createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (sha !== SDK_SHA256) throw new Error(`wasi-sdk checksum mismatch: ${sha}`);
  execFileSync('tar', ['xzf', archive, '-C', cache], { stdio: 'inherit' });
  return dir;
}

function buildWasm() {
  const clang = path.join(sdk(), 'bin', 'clang++');
  const target = wasm;
  const flags = [
    '--target=wasm32',
    ...COMMON,
    '-msimd128',
    // Shared memory for the ring buffers: atomics, and bulk memory to set up its data
    '-matomics',
    '-mbulk-memory',
    '-nostdlib',
    '-fvisibility=hidden',
    '-Wl,--no-entry',
    '-Wl,--import-memory',
    '-Wl,--shared-memory',
    '-Wl,--initial-memory=16777216',
    '-Wl,--max-memory=4294967296',
    '-Wl,--strip-all',
    '-o',
    target
  ];
  execFileSync(clang, [...flags, ...sources], { stdio: 'inherit' });
  console.log(`${path.relative(process.cwd(), target)}: ${statSync(target).size} bytes`);
}

function buildResampler() {
  const root = sdk();
  const flags = [
    '--target=wasm32-wasip1',
    `--sysroot=${path.join(root, 'share', 'wasi-sysroot')}`,
    // A library: no main; _initialize runs the static constructors
    '-mexec-model=reactor',
    ...COMMON,
    '-msimd128',
    '-DNDEBUG',
    '-fvisibility=hidden',
    '-Wl,--strip-all',
    '-o',
    resamplerWasm
  ];
  const files = [
    path.join(here, 'src', 'resampler.cpp'),
    path.join(here, 'vendor', 'r8brain', 'r8bbase.cpp')
  ];
  execFileSync(path.join(root, 'bin', 'clang++'), [...flags, ...files], { stdio: 'inherit' });
  console.log(
    `${path.relative(process.cwd(), resamplerWasm)}: ${statSync(resamplerWasm).size} bytes`
  );
}

function buildNative() {
  const compiler = process.env.CXX ?? 'g++';
  const sanitize = !process.argv.includes('--no-sanitize');
  // The fixture, compared with the module byte for byte; the ring protocol under random use
  for (const [name, main] of [
    ['native-fixture', 'main.cpp'],
    ['native-rings', 'rings.cpp']
  ]) {
    const target = path.join(out, name);
    const flags = [
      ...COMMON,
      '-g',
      ...(sanitize ? ['-fsanitize=address,undefined', '-fno-sanitize-recover=all'] : []),
      '-o',
      target
    ];
    execFileSync(compiler, [...flags, ...sources, path.join(here, 'tests', 'native', main)], {
      stdio: 'inherit'
    });
    console.log(
      `${path.relative(process.cwd(), target)} (${compiler}${sanitize ? ', ASan + UBSan' : ''})`
    );
  }
}

mkdirSync(out, { recursive: true });
if (process.argv.includes('native')) buildNative();
else {
  buildWasm();
  buildResampler();
}
