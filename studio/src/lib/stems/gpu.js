// @ts-check
/**
 * WebGPU plumbing for the stems engine: device, tensors on the GPU, and plans: a static
 * sequence of compute dispatches recorded once and run any number of times (ADR 011).
 */

// Spec values: TypeScript's DOM lib declares WebGPU's types but not these constants
const MAP_READ = 0x1;
const COPY_SRC = 0x4;
const COPY_DST = 0x8;
const UNIFORM = 0x40;
const STORAGE = 0x80;
const QUERY_RESOLVE = 0x200;
// WebGPU's largest query set
const QUERIES_PER_SET = 4096;

export const WORKGROUP_SIZE = 256;
const MAX_WORKGROUPS_PER_DIMENSION = 65535;

/**
 * A tensor with its own buffer (weights, uploads), or a planned one: `planned` is shared by its
 * reshaped views and gets a buffer when the plan is compiled.
 * @typedef {{ size: number, buffer: GPUBuffer | null }} PlannedBuffer
 * @typedef {{ buffer?: GPUBuffer, planned?: PlannedBuffer, offset: number, shape: number[] }} Tensor
 */

/** The buffer holding a tensor; a planned one has it once its plan is compiled. @param {Tensor} tensor */
export function bufferOf(tensor) {
  const buffer = tensor.buffer ?? tensor.planned?.buffer;
  if (!buffer) throw new Error('Tensor has no buffer: compile its plan first');
  return buffer;
}

/** @param {number[]} shape */
export const elementCount = shape => shape.reduce((product, dim) => product * dim, 1);

/** A device with the largest buffers the adapter allows, or null without WebGPU. */
export async function requestDevice() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const { maxBufferSize, maxStorageBufferBindingSize, maxStorageBuffersPerShaderStage } =
    adapter.limits;
  /** @type {GPUFeatureName[]} */
  const timestamps = adapter.features.has('timestamp-query') ? ['timestamp-query'] : [];
  return adapter.requestDevice({
    requiredFeatures: timestamps,
    requiredLimits: { maxBufferSize, maxStorageBufferBindingSize, maxStorageBuffersPerShaderStage }
  });
}

/**
 * A zero-filled tensor on the GPU.
 * @param {GPUDevice} device
 * @param {number[]} shape
 * @returns {Tensor}
 */
export function createTensor(device, shape) {
  const buffer = device.createBuffer({
    size: Math.max(4, elementCount(shape) * 4),
    usage: STORAGE | COPY_SRC | COPY_DST
  });
  return { buffer, offset: 0, shape };
}

/**
 * A tensor holding `data`.
 * @param {GPUDevice} device
 * @param {number[]} shape
 * @param {Float32Array} data
 */
export function uploadTensor(device, shape, data) {
  const tensor = createTensor(device, shape);
  device.queue.writeBuffer(tensor.buffer, 0, data);
  return tensor;
}

/**
 * Copies a tensor back to the CPU.
 * @param {GPUDevice} device
 * @param {Tensor} tensor
 */
export async function readTensor(device, tensor) {
  const bytes = elementCount(tensor.shape) * 4;
  const staging = device.createBuffer({ size: bytes, usage: MAP_READ | COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(bufferOf(tensor), tensor.offset, staging, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(MAP_READ);
  const data = new Float32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();
  return data;
}

/**
 * Workgroups covering `count` invocations, folded into a second dimension past the
 * per-dimension limit. Shaders rebuild the index as `id.x + id.y * workgroups.x * WORKGROUP_SIZE`.
 * @param {number} count
 * @returns {[number, number, number]}
 */
export function grid(count) {
  const groups = Math.ceil(count / WORKGROUP_SIZE);
  const width = Math.min(groups, MAX_WORKGROUPS_PER_DIMENSION);
  return [width, Math.ceil(groups / width), 1];
}

/**
 * Uniform values for a shader's `Params` struct: unsigned integers first, then floats.
 * @param {number[]} integers
 * @param {number[]} [floats]
 */
export function packParams(integers, floats = []) {
  const count = integers.length + floats.length;
  const data = new ArrayBuffer(Math.ceil((count * 4) / 16) * 16);
  new Uint32Array(data, 0, integers.length).set(integers);
  new Float32Array(data, integers.length * 4, floats.length).set(floats);
  return data;
}

/**
 * @typedef {{ code: string, entryPoint?: string, name?: string, params: ArrayBuffer,
 *   tensors: (Tensor | null)[], workgroups: [number, number, number] }} Dispatch
 * @typedef {{ label: string, end: number }} Slice dispatches [previous end, end) of the plan
 */

/**
 * A plan: dispatches recorded once, then compiled and run any number of times. Shader
 * convention: binding 0 is the uniform `params`, bindings 1.. are the tensors in the order given;
 * null leaves a binding out, for entry points that do not use it.
 *
 * Tensors made with tensor() have no memory until compile(): it gives each a buffer, shared with
 * tensors whose lifetimes (from the first to the last dispatch that binds them) do not overlap.
 * Inputs (written before a run) live from the start, pinned tensors (read after a run) to the end.
 * run() submits one slice (see boundary()) at a time and waits for it.
 * @param {GPUDevice} device
 */
export function createPlan(device) {
  /** @type {Required<Dispatch>[]} */
  const steps = [];
  /** @type {Slice[]} */
  const slices = [];
  /** @type {Set<PlannedBuffer>} */
  const pinned = new Set();
  /** @type {Set<PlannedBuffer>} */
  const inputs = new Set();
  /** @type {Map<string, GPUComputePipeline>} */
  const pipelines = new Map();
  /** @type {{ bindGroups: GPUBindGroup[], buffers: GPUBuffer[], uniform: GPUBuffer } | null} */
  let compiled = null;
  /** @type {Map<string, { count: number, milliseconds: number }>} */
  const totals = new Map();

  /** @param {string} code @param {string} entryPoint */
  const pipelineFor = (code, entryPoint) => {
    const key = `${entryPoint}\n${code}`;
    let pipeline = pipelines.get(key);
    if (!pipeline) {
      pipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code }), entryPoint }
      });
      pipelines.set(key, pipeline);
    }
    return pipeline;
  };

  /** Buffers for the planned tensors, from their lifetimes, largest first. */
  const assignBuffers = () => {
    /** @type {Map<PlannedBuffer, { first: number, last: number }>} */
    const lifetimes = new Map();
    steps.forEach(({ tensors }, index) => {
      for (const tensor of tensors) {
        if (!tensor?.planned) continue;
        const life = lifetimes.get(tensor.planned) ?? { first: index, last: index };
        life.last = index;
        lifetimes.set(tensor.planned, life);
      }
    });
    for (const planned of inputs)
      lifetimes.set(planned, { first: -1, last: lifetimes.get(planned)?.last ?? -1 });
    for (const planned of pinned) {
      const life = lifetimes.get(planned) ?? { first: steps.length, last: steps.length };
      lifetimes.set(planned, { ...life, last: Infinity });
    }
    /** @type {{ size: number, lives: { first: number, last: number }[], planned: PlannedBuffer[] }[]} */
    const shared = [];
    const bySize = [...lifetimes].sort(([first], [second]) => second.size - first.size);
    for (const [planned, life] of bySize) {
      const free = shared
        .filter(
          ({ size, lives }) =>
            size >= planned.size &&
            lives.every(other => other.last < life.first || other.first > life.last)
        )
        .sort((first, second) => first.size - second.size)[0];
      if (free) {
        free.lives.push(life);
        free.planned.push(planned);
      } else {
        shared.push({
          size: Math.ceil(planned.size / 256) * 256,
          lives: [life],
          planned: [planned]
        });
      }
    }
    return shared.map(({ size, planned }) => {
      const buffer = device.createBuffer({ size, usage: STORAGE | COPY_SRC | COPY_DST });
      for (const tensor of planned) tensor.buffer = buffer;
      return buffer;
    });
  };

  /** @param {Required<Dispatch>} step @param {GPUBuffer} uniform @param {number} offset */
  const bindGroupFor = ({ code, entryPoint, params, tensors }, uniform, offset) => {
    const pipeline = pipelineFor(code, entryPoint);
    /** @type {GPUBindGroupEntry[]} */
    const entries = [
      { binding: 0, resource: { buffer: uniform, offset, size: params.byteLength } }
    ];
    tensors.forEach((tensor, index) => {
      if (!tensor) return;
      entries.push({
        binding: index + 1,
        resource: {
          buffer: bufferOf(tensor),
          offset: tensor.offset,
          size: elementCount(tensor.shape) * 4
        }
      });
    });
    return device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
  };

  /** @param {GPUComputePassEncoder} pass @param {number} index */
  const encodeStep = (pass, index) => {
    const { code, entryPoint, workgroups } = steps[index];
    pass.setPipeline(pipelineFor(code, entryPoint));
    pass.setBindGroup(0, compiled.bindGroups[index]);
    pass.dispatchWorkgroups(...workgroups);
  };

  /** Encodes steps [first, end) with a timestamp pair each, and adds their times to `totals`. */
  const encodeTimed = async (/** @type {number} */ first, /** @type {number} */ end) => {
    for (let start = first; start < end; start += QUERIES_PER_SET / 2) {
      const count = Math.min(QUERIES_PER_SET / 2, end - start);
      const querySet = device.createQuerySet({ type: 'timestamp', count: 2 * count });
      const resolved = device.createBuffer({ size: 16 * count, usage: QUERY_RESOLVE | COPY_SRC });
      const readback = device.createBuffer({ size: 16 * count, usage: MAP_READ | COPY_DST });
      const encoder = device.createCommandEncoder();
      for (let offset = 0; offset < count; offset++) {
        const pass = encoder.beginComputePass({
          timestampWrites: {
            querySet,
            beginningOfPassWriteIndex: 2 * offset,
            endOfPassWriteIndex: 2 * offset + 1
          }
        });
        encodeStep(pass, start + offset);
        pass.end();
      }
      encoder.resolveQuerySet(querySet, 0, 2 * count, resolved, 0);
      encoder.copyBufferToBuffer(resolved, 0, readback, 0, 16 * count);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(MAP_READ);
      const stamps = new BigUint64Array(readback.getMappedRange());
      for (let offset = 0; offset < count; offset++) {
        const { name } = steps[start + offset];
        const total = totals.get(name) ?? { count: 0, milliseconds: 0 };
        total.count += 1;
        total.milliseconds += Number(stamps[2 * offset + 1] - stamps[2 * offset]) / 1e6;
        totals.set(name, total);
      }
      readback.destroy();
      resolved.destroy();
      querySet.destroy();
    }
  };

  return {
    /** A tensor without memory until compile(). @param {number[]} shape @returns {Tensor} */
    tensor(shape) {
      if (compiled) throw new Error('The plan is compiled');
      return {
        planned: { size: Math.max(4, elementCount(shape) * 4), buffer: null },
        offset: 0,
        shape
      };
    },

    /** Marks a tensor written before each run. @param {Tensor} tensor */
    input(tensor) {
      if (tensor.planned) inputs.add(tensor.planned);
    },

    /** Keeps a tensor readable after a run. @param {Tensor} tensor */
    pin(tensor) {
      if (tensor.planned) pinned.add(tensor.planned);
    },

    /** @param {Dispatch} call */
    dispatch({ code, entryPoint = 'main', name = entryPoint, params, tensors, workgroups }) {
      if (compiled) throw new Error('The plan is compiled');
      steps.push({ code, entryPoint, name, params, tensors, workgroups });
    },

    /** Ends a slice: run() submits and waits slice by slice. @param {string} label */
    boundary(label) {
      if (slices.at(-1)?.end !== steps.length) slices.push({ label, end: steps.length });
    },

    /**
     * Creates the buffers, uniforms and bind groups. Rejects when a tensor is larger than the
     * device can bind or the GPU is out of memory: a shorter chunk needs less of both.
     */
    async compile() {
      if (compiled) return;
      this.boundary('end');
      const limit = device.limits.maxStorageBufferBindingSize;
      const largest = Math.max(
        0,
        ...steps.flatMap(({ tensors }) =>
          tensors.map(tensor => (tensor ? elementCount(tensor.shape) * 4 : 0))
        )
      );
      if (largest > limit) {
        throw new Error(
          `A tensor of ${largest} bytes exceeds the device's binding limit of ${limit}`
        );
      }
      device.pushErrorScope('out-of-memory');
      const buffers = assignBuffers();
      const stride = Math.max(256, device.limits.minUniformBufferOffsetAlignment);
      const uniform = device.createBuffer({
        size: Math.max(stride, steps.length * stride),
        usage: UNIFORM | COPY_DST
      });
      const error = await device.popErrorScope();
      if (error) {
        for (const buffer of [...buffers, uniform]) buffer.destroy();
        throw new Error(`Not enough GPU memory for the plan: ${error.message}`);
      }
      const data = new Uint8Array(steps.length * stride);
      steps.forEach(({ params }, index) => data.set(new Uint8Array(params), index * stride));
      device.queue.writeBuffer(uniform, 0, data);
      compiled = { buffers, uniform, bindGroups: [] };
      compiled.bindGroups = steps.map((step, index) => bindGroupFor(step, uniform, index * stride));
    },

    /** Bytes of GPU memory the compiled plan holds, weights and uploads excluded. */
    get memoryBytes() {
      return compiled ? compiled.buffers.reduce((sum, buffer) => sum + buffer.size, 0) : 0;
    },

    /**
     * Writes the inputs, then submits the slices one at a time, waiting for each. With
     * `profile`, every dispatch is timed (see timings()).
     * @param {[Tensor, Float32Array][]} writes
     * @param {{ profile?: boolean, onSlice?: (label: string, done: number, total: number) => void,
     *   signal?: AbortSignal }} [options]
     */
    async run(writes, { profile = false, onSlice, signal } = {}) {
      if (!compiled) throw new Error('Compile the plan first');
      for (const [tensor, data] of writes)
        device.queue.writeBuffer(bufferOf(tensor), tensor.offset, data);
      const timed = profile && device.features.has('timestamp-query');
      let first = 0;
      for (const [index, { label, end }] of slices.entries()) {
        signal?.throwIfAborted();
        if (timed) {
          await encodeTimed(first, end);
        } else {
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginComputePass();
          for (let step = first; step < end; step++) encodeStep(pass, step);
          pass.end();
          device.queue.submit([encoder.finish()]);
          await device.queue.onSubmittedWorkDone();
        }
        first = end;
        onSlice?.(label, index + 1, slices.length);
      }
    },

    /** GPU time per dispatch name over the profiled runs since the last call, largest first. */
    timings() {
      const result = [...totals]
        .map(([name, { count, milliseconds }]) => ({
          name,
          count,
          milliseconds: Math.round(milliseconds)
        }))
        .sort((first, second) => second.milliseconds - first.milliseconds);
      totals.clear();
      return result;
    },

    /** Frees the plan's GPU memory. */
    destroy() {
      if (!compiled) return;
      for (const buffer of [...compiled.buffers, compiled.uniform]) buffer.destroy();
      compiled = null;
    }
  };
}
