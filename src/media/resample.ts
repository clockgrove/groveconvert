const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Zero crossings of the filter on each side: enough to keep speech and drop what would fold back. */
const LOBES = 16;
/** The most filter phases kept; unusual pairs of rates use the nearest of this many. */
const MAX_PHASES = 1024;

/**
 * Changes a stream's sample rate with a windowed-sinc filter. Pieces of any length go in, and the same
 * samples come out however the stream was cut.
 */
export class Resampler {
  readonly #from: number;
  readonly #to: number;
  readonly #reach: number;
  readonly #phases: Float32Array[];
  /** Input samples still needed, and the index in the stream of the first one. */
  #held: Float32Array = new Float32Array(0);
  #heldAt = 0;
  #in = 0;
  #out = 0;

  constructor(from: number, to: number) {
    const divisor = gcd(from, to);
    this.#from = from / divisor;
    this.#to = to / divisor;
    const cutoff = Math.min(1, to / from);
    this.#reach = Math.ceil(LOBES / cutoff);
    const count = from === to ? 0 : Math.min(this.#to, MAX_PHASES);
    this.#phases = Array.from({ length: count }, (_, p) => {
      const taps = new Float32Array(2 * this.#reach);
      let sum = 0;
      for (let i = 0; i < taps.length; i++) {
        const x = i - this.#reach + 1 - p / count;
        const t = x * cutoff;
        const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
        const w = Math.abs(x) >= this.#reach ? 0 : Math.cos((Math.PI * x) / (2 * this.#reach)) ** 2;
        taps[i] = sinc * w;
        sum += sinc * w;
      }
      return taps.map((v) => v / sum);
    });
  }

  push(samples: Float32Array): Float32Array {
    if (this.#phases.length === 0) return samples;
    this.#in += samples.length;
    const joined = new Float32Array(this.#held.length + samples.length);
    joined.set(this.#held);
    joined.set(samples, this.#held.length);
    this.#held = joined;
    // The last output that has all the input its filter reaches.
    return this.#make(Math.floor(((this.#in - this.#reach) * this.#to) / this.#from));
  }

  /** What is left once the stream has ended. */
  flush(): Float32Array {
    if (this.#phases.length === 0) return new Float32Array(0);
    return this.#make(Math.round((this.#in * this.#to) / this.#from));
  }

  #make(until: number): Float32Array {
    const count = Math.max(0, until - this.#out);
    const out = new Float32Array(count);
    const held = this.#held;
    for (let n = 0; n < count; n++) {
      const position = (this.#out + n) * this.#from;
      let base = Math.floor(position / this.#to);
      let phase = Math.round(((position % this.#to) * this.#phases.length) / this.#to);
      if (phase === this.#phases.length) {
        phase = 0;
        base++;
      }
      const taps = this.#phases[phase] as Float32Array;
      const first = base - this.#reach + 1 - this.#heldAt;
      let sum = 0;
      for (let i = Math.max(0, -first); i < taps.length && first + i < held.length; i++) {
        sum += (held[first + i] as number) * (taps[i] as number);
      }
      out[n] = sum;
    }
    this.#out += count;
    const keepFrom = Math.floor((this.#out * this.#from) / this.#to) - this.#reach;
    const drop = Math.min(held.length, Math.max(0, keepFrom - this.#heldAt));
    this.#held = held.slice(drop);
    this.#heldAt += drop;
    return out;
  }
}
