import type { PoseFrame } from '@/core/pose/types'
import type { LatencyStats, PoseSource, SourceStatus } from './source'

/**
 * No camera and no pose model: nothing is seen, so nothing can be judged.
 *
 * The home version uses this when the camera cannot be used (refused, missing,
 * or the pose model is not installed) and the person chooses to be led through
 * the routine anyway. It never produces a frame. A session run on it counts
 * repetitions by the clock only and says so.
 */
export class NoPictureSource implements PoseSource {
  readonly kind = 'none' as const
  readonly detail = null
  readonly video = null
  readonly stats: LatencyStats = { fps: 0, inferenceMs: 0, captureToPoseMs: 0 }
  status: SourceStatus = 'idle'
  private listeners = new Set<(status: SourceStatus) => void>()

  async start(): Promise<void> {
    this.set('running')
  }

  stop(): void {
    this.set('idle')
  }

  onFrame(_cb: (frame: PoseFrame, brightness: number | null) => void): () => void {
    return () => undefined
  }

  onStatus(cb: (status: SourceStatus) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private set(status: SourceStatus): void {
    if (this.status === status) return
    this.status = status
    for (const l of this.listeners) l(status)
  }
}
