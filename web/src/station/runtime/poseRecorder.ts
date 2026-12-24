/**
 * Keeps the skeleton's keypoint positions for a session: 33 points, ten times
 * a second, as numbers. No picture is ever part of this. The series is sent
 * to the server after the session and deleted there after the retention
 * period; it exists so a therapist or engineer can replay how a rule judged a
 * movement.
 *
 * Layout, little-endian int16: per frame, the time since the previous kept
 * frame in milliseconds, then for each of 33 landmarks x, y, visibility, each
 * scaled by 10000 and clamped.
 */
import type { PoseFrame } from '@/core/pose/types'

export const POSE_HZ = 10
const PER_FRAME = 1 + 33 * 3
const MAX_FRAMES = 15 * 60 * POSE_HZ

export class PoseRecorder {
  private chunks: Int16Array[] = []
  private lastT: number | null = null
  frames = 0

  reset(): void {
    this.chunks = []
    this.lastT = null
    this.frames = 0
  }

  add(frame: PoseFrame): void {
    if (this.frames >= MAX_FRAMES) return
    if (this.lastT !== null && frame.t - this.lastT < 1000 / POSE_HZ - 5) return
    const row = new Int16Array(PER_FRAME)
    row[0] = Math.min(32767, Math.round(this.lastT === null ? 0 : frame.t - this.lastT))
    for (let i = 0; i < 33; i++) {
      const lm = frame.landmarks[i]
      const base = 1 + i * 3
      row[base] = q(lm?.x ?? 0)
      row[base + 1] = q(lm?.y ?? 0)
      row[base + 2] = q(lm?.visibility ?? 0)
    }
    this.chunks.push(row)
    this.lastT = frame.t
    this.frames += 1
  }

  /** The raw series as bytes. */
  bytes(): Uint8Array {
    const out = new Int16Array(this.frames * PER_FRAME)
    this.chunks.forEach((c, i) => out.set(c, i * PER_FRAME))
    return new Uint8Array(out.buffer)
  }

  /** Compressed with deflate where the browser can; otherwise as it is. */
  async packed(): Promise<Blob> {
    const raw = this.bytes()
    if (typeof CompressionStream === 'undefined') return new Blob([raw as BlobPart])
    const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))
    return new Response(stream).blob()
  }
}

function q(v: number): number {
  return Math.max(-32768, Math.min(32767, Math.round(v * 10000)))
}

/** Reads a series back (after any decompression). Used by the replay tool and the tests. */
export function decodePose(bytes: Uint8Array): { dt: number; points: { x: number; y: number; visibility: number }[] }[] {
  const data = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2))
  const frames = []
  for (let f = 0; f + PER_FRAME <= data.length; f += PER_FRAME) {
    const points = []
    for (let i = 0; i < 33; i++) {
      const b = f + 1 + i * 3
      points.push({ x: (data[b] ?? 0) / 10000, y: (data[b + 1] ?? 0) / 10000, visibility: (data[b + 2] ?? 0) / 10000 })
    }
    frames.push({ dt: data[f] ?? 0, points })
  }
  return frames
}
