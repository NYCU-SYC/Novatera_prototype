import type { PoseFrame } from '@/core/pose/types'

/**
 * Where pose frames come from. The station does not care whether that is the
 * live camera with the pose model, or (in development and automated tests
 * only) a labelled replay.
 */
export type SourceStatus =
  | 'idle'
  | 'starting'
  | 'running'
  /** No camera is attached to this device. */
  | 'noCamera'
  /** The browser or the person refused camera access. */
  | 'denied'
  /** The pose model file is not installed on this station. */
  | 'modelMissing'
  | 'error'

export interface LatencyStats {
  /** Frames delivered per second over the last few seconds. */
  fps: number
  /** Median time the pose model took per frame, ms. */
  inferenceMs: number
  /** Median time from the camera presenting a frame to the pose being ready, ms. */
  captureToPoseMs: number
}

export interface PoseSource {
  /** `none`: no picture at all (the home version's guided session when the camera cannot be used). */
  readonly kind: 'camera' | 'replay' | 'none'
  readonly status: SourceStatus
  readonly detail: string | null
  /** The live picture to show the person, when there is one. */
  readonly video: HTMLVideoElement | null
  /** Takes the live picture back when no page is showing it, so that it keeps playing. */
  park?(video: HTMLVideoElement): void
  readonly stats: LatencyStats
  start(): Promise<void>
  stop(): void
  onFrame(cb: (frame: PoseFrame, brightness: number | null) => void): () => void
  onStatus(cb: (status: SourceStatus) => void): () => void
}

/** Rolling median over the last N samples; cheap enough to run every frame. */
export class RollingMedian {
  private values: number[] = []
  constructor(private readonly size = 60) {}
  add(v: number): void {
    this.values.push(v)
    if (this.values.length > this.size) this.values.shift()
  }
  get median(): number {
    if (this.values.length === 0) return 0
    const s = [...this.values].sort((a, b) => a - b)
    return s[Math.floor(s.length / 2)] ?? 0
  }
}
