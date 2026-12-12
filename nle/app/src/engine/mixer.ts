import type { AudioLevels, Track, TrackEq } from "../types";
import { clamp } from "./demoProject";

export const blankLevels = (): AudioLevels => ({
  master_left_db: -60,
  master_right_db: -60,
  track_peaks_db: {},
});
export const eqBands = [
  ["low_db", "lowshelf", 120],
  ["mid_db", "peaking", 1200],
  ["high_db", "highshelf", 8000],
] as const;

function makeFilters(ctx: BaseAudioContext) {
  return eqBands.map(([, type, hz]) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = hz;
    f.Q.value = 1;
    return f;
  });
}
function equalize(filters: BiquadFilterNode[], eq?: TrackEq) {
  filters.forEach((node, i) => {
    const db = eq?.[eqBands[i][0]] ?? 0;
    if (node.gain.value !== db) node.gain.value = db;
  });
}
export function softLimit(ctx: BaseAudioContext) {
  const node = ctx.createWaveShaper();
  const curve = new Float32Array(4097);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i / (curve.length - 1)) * 2 - 1) * 4);
  node.curve = curve;
  const input = ctx.createGain();
  input.gain.value = 0.25;
  input.connect(node).connect(ctx.destination);
  return { input, output: node };
}
export function offlineTrack(ctx: OfflineAudioContext, input: AudioNode, t: Track) {
  if (!t.eq || !Object.values(t.eq).some(Boolean)) return input;
  const filters = makeFilters(ctx);
  equalize(filters, t.eq);
  let node = input;
  for (const f of filters) node = node.connect(f);
  return node;
}

type Input = { source: MediaElementAudioSourceNode; gain: GainNode; pan: StereoPannerNode; track: string };
type Bus = { filters: BiquadFilterNode[]; meter: AnalyserNode };
export class Mixer {
  private ctx = new AudioContext({ latencyHint: "interactive" });
  private master = softLimit(this.ctx);
  private meters = [this.analyzer(), this.analyzer()];
  private scratch = new Float32Array(1024);
  private inputs = new Map<HTMLMediaElement, Input>();
  private tracks = new Map<string, Bus>();
  private next = 0;
  constructor() {
    const split = this.ctx.createChannelSplitter(2);
    this.master.output.connect(split);
    this.meters.forEach((node, i) => split.connect(node, i));
  }
  private analyzer() {
    const meter = this.ctx.createAnalyser();
    meter.fftSize = 1024;
    return meter;
  }
  private bus(track: Track) {
    let bus = this.tracks.get(track.id);
    if (!bus) {
      const filters = makeFilters(this.ctx);
      const meter = this.analyzer();
      filters[0].connect(filters[1]).connect(filters[2]).connect(meter).connect(this.master.input);
      bus = { filters, meter };
      this.tracks.set(track.id, bus);
    }
    equalize(bus.filters, track.eq);
    return bus;
  }
  update(el: HTMLMediaElement, track: Track, gain: number, pan: number) {
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
    const bus = this.bus(track);
    let nodes = this.inputs.get(el);
    if (!nodes) {
      const source = this.ctx.createMediaElementSource(el);
      const volume = this.ctx.createGain();
      const balance = this.ctx.createStereoPanner();
      source.connect(volume).connect(balance).connect(bus.filters[0]);
      nodes = { source, gain: volume, pan: balance, track: track.id };
      this.inputs.set(el, nodes);
    } else if (nodes.track !== track.id) {
      nodes.pan.disconnect();
      nodes.pan.connect(bus.filters[0]);
      nodes.track = track.id;
    }
    const now = this.ctx.currentTime;
    nodes.gain.gain.setTargetAtTime(gain, now, 0.005);
    nodes.pan.pan.setTargetAtTime(clamp(pan, -1, 1), now, 0.005);
    el.preservesPitch = false;
    el.volume = 1;
  }
  private measure(meter: AnalyserNode) {
    meter.getFloatTimeDomainData(this.scratch);
    let peak = 0.001;
    for (let i = 0; i < this.scratch.length; i++) peak = Math.max(peak, Math.abs(this.scratch[i]));
    return 20 * Math.log10(peak);
  }
  levels() {
    const now = performance.now();
    if (this.next > now) return;
    this.next = now + 65;
    return {
      master_left_db: this.measure(this.meters[0]),
      master_right_db: this.measure(this.meters[1]),
      track_peaks_db: Object.fromEntries(
        Array.from(this.tracks, ([key, bus]) => [key, this.measure(bus.meter)]),
      ),
    };
  }
  release(el: HTMLMediaElement) {
    const input = this.inputs.get(el);
    if (!input) return;
    input.source.disconnect();
    input.gain.disconnect();
    input.pan.disconnect();
    this.inputs.delete(el);
    if (!Array.from(this.inputs.values()).some((a) => a.track === input.track)) {
      const bus = this.tracks.get(input.track);
      bus?.filters.forEach((node) => node.disconnect());
      bus?.meter.disconnect();
      this.tracks.delete(input.track);
    }
  }
  close() {
    void this.ctx.close().catch(() => {});
  }
}
