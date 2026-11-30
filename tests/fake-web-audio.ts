import { vi } from "vitest";

/** Targets are applied immediately; this fake verifies routing, never audible quality. */
export function parameter(value = 0) {
  const param = {
    value,
    setValueAtTime: vi.fn((next: number, _when: number) => {
      param.value = next;
    }),
    setTargetAtTime: vi.fn((next: number, _when: number, _constant: number) => {
      param.value = next;
    }),
    linearRampToValueAtTime: vi.fn((next: number, _when: number) => {
      param.value = next;
    }),
    exponentialRampToValueAtTime: vi.fn((next: number, _when: number) => {
      param.value = next;
    }),
    cancelScheduledValues: vi.fn((_when: number) => {}),
    cancelAndHoldAtTime: vi.fn((_when: number) => {}),
  };
  return param;
}

export class FakeNode {
  readonly outputs = new Set<unknown>();
  readonly connect = vi.fn((destination: unknown) => {
    this.outputs.add(destination);
    return destination;
  });
  readonly disconnect = vi.fn(() => this.outputs.clear());
}

export class FakeGain extends FakeNode {
  readonly gain = parameter(1);
}

export class FakeBufferSource extends FakeNode {
  buffer: unknown;
  onended: (() => void) | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  readonly playbackRate = parameter(1);
  readonly start = vi.fn((_when?: number, _offset?: number, _duration?: number) => {});
  readonly stop = vi.fn((_when?: number) => {});
}

export class FakeFilter extends FakeNode {
  type = "lowpass" as const;
  readonly frequency = parameter(24_000);
  readonly Q = parameter(1);
  readonly gain = parameter(0);
}

export class FakePanner extends FakeNode {
  panningModel: "equalpower" | "HRTF" = "equalpower";
  distanceModel: "inverse" | "linear" | "exponential" = "inverse";
  refDistance = 1;
  maxDistance = 10_000;
  rolloffFactor = 1;
  coneInnerAngle = 360;
  coneOuterAngle = 360;
  coneOuterGain = 0;
  readonly positionX = parameter();
  readonly positionY = parameter();
  readonly positionZ = parameter();
  readonly orientationX = parameter(1);
  readonly orientationY = parameter();
  readonly orientationZ = parameter();
}

export class FakeConvolver extends FakeNode {
  buffer: unknown = null;
  normalize = true;
}

export class FakeCompressor extends FakeNode {
  readonly threshold = parameter(-24);
  readonly knee = parameter(30);
  readonly ratio = parameter(12);
  readonly attack = parameter(0.003);
  readonly release = parameter(0.25);
}

export class FakeMedia {
  src = "";
  crossOrigin: string | null = null;
  preload = "";
  loop = false;
  currentTime = 0;
  playbackRate = 1;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly play = vi.fn(async () => {});
  readonly pause = vi.fn(() => {});
  readonly load = vi.fn(() => {});
  readonly removeAttribute = vi.fn((name: string) => {
    if (name === "src") this.src = "";
  });
}

export class FakeContext {
  state: "suspended" | "running" | "closed" | "interrupted" = "suspended";
  currentTime = 2;
  readonly sampleRate = 48_000;
  readonly destination = new FakeNode();
  readonly sources: FakeBufferSource[] = [];
  readonly gains: FakeGain[] = [];
  readonly filters: FakeFilter[] = [];
  readonly panners: FakePanner[] = [];
  readonly convolvers: FakeConvolver[] = [];
  readonly compressors: FakeCompressor[] = [];
  readonly mediaSources: FakeNode[] = [];
  readonly listener = {
    positionX: parameter(), positionY: parameter(), positionZ: parameter(),
    forwardX: parameter(), forwardY: parameter(), forwardZ: parameter(-1),
    upX: parameter(), upY: parameter(1), upZ: parameter(),
  };
  readonly createGain = vi.fn(() => {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  });
  readonly createBufferSource = vi.fn(() => {
    const node = new FakeBufferSource();
    this.sources.push(node);
    return node;
  });
  readonly createBiquadFilter = vi.fn(() => {
    const node = new FakeFilter();
    this.filters.push(node);
    return node;
  });
  readonly createPanner = vi.fn(() => {
    const node = new FakePanner();
    this.panners.push(node);
    return node;
  });
  readonly createConvolver = vi.fn(() => {
    const node = new FakeConvolver();
    this.convolvers.push(node);
    return node;
  });
  readonly createDynamicsCompressor = vi.fn(() => {
    const node = new FakeCompressor();
    this.compressors.push(node);
    return node;
  });
  readonly createMediaElementSource = vi.fn((_element: unknown) => {
    const node = new FakeNode();
    this.mediaSources.push(node);
    return node;
  });
  readonly decodeAudioData = vi.fn(async (_bytes: ArrayBuffer): Promise<unknown> => ({
    duration: 1, numberOfChannels: 1, length: 48_000, sampleRate: this.sampleRate,
  }));
  readonly resume = vi.fn(async () => {
    this.state = "running";
  });
  readonly close = vi.fn(async () => {
    this.state = "closed";
  });
}

/** Sum gains along every dry route. Parallel leaks/double connections are observable. */
export function directGain(source: FakeNode, destination: FakeNode): number {
  function visit(node: FakeNode, visited: ReadonlySet<FakeNode>): number {
    if (node === destination) return 1;
    if (node instanceof FakeConvolver || visited.has(node)) return 0;
    const nextVisited = new Set(visited).add(node);
    const multiplier = node instanceof FakeGain ? node.gain.value : 1;
    let sum = 0;
    for (const output of node.outputs) {
      if (output instanceof FakeNode) sum += visit(output, nextVisited);
    }
    return multiplier * sum;
  }
  return visit(source, new Set());
}

export function hasRoute(source: FakeNode, destination: FakeNode): boolean {
  const visited = new Set<FakeNode>();
  const pending: FakeNode[] = [source];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node || visited.has(node)) continue;
    if (node === destination) return true;
    visited.add(node);
    for (const output of node.outputs) if (output instanceof FakeNode) pending.push(output);
  }
  return false;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export async function flushAsync(): Promise<void> {
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
}
