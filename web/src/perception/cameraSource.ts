import type { PoseLandmarker } from '@mediapipe/tasks-vision'
import type { PoseFrame } from '@/core/pose/types'
import { RollingMedian, type LatencyStats, type PoseSource, type SourceStatus } from './source'

/**
 * The real thing: the device camera, and MediaPipe Pose Landmarker running in
 * this browser. Frames never leave the device and are never stored; only the
 * 33 landmark positions go on to the rules.
 *
 * Both the WebAssembly runtime and the model file are served from the
 * station's own origin, so recognition keeps working with the network down.
 */
const WASM = { wasmLoaderPath: '/mediapipe/vision_wasm_internal.js', wasmBinaryPath: '/mediapipe/vision_wasm_internal.wasm' }

export interface CameraSourceOptions {
  /** `lite` is faster; `full` is steadier on weak or partly hidden poses. */
  model: 'lite' | 'full'
  deviceId?: string
}

export class CameraPoseSource implements PoseSource {
  readonly kind = 'camera' as const
  status: SourceStatus = 'idle'
  detail: string | null = null
  video: HTMLVideoElement | null = null
  private landmarker: PoseLandmarker | null = null
  private stream: MediaStream | null = null
  private frameCbs = new Set<(f: PoseFrame, b: number | null) => void>()
  private statusCbs = new Set<(s: SourceStatus) => void>()
  private running = false
  private lastVideoTime = -1
  private lastTs = 0
  private probe: CanvasRenderingContext2D | null = null
  private brightness: number | null = null
  private brightnessAt = 0
  private frameTimes: number[] = []
  private inference = new RollingMedian()
  private captureToPose = new RollingMedian()

  constructor(private readonly opts: CameraSourceOptions = { model: 'lite' }) {}

  get stats(): LatencyStats {
    const now = performance.now()
    this.frameTimes = this.frameTimes.filter((t) => now - t < 3000)
    return {
      fps: this.frameTimes.length / 3,
      inferenceMs: this.inference.median,
      captureToPoseMs: this.captureToPose.median,
    }
  }

  onFrame(cb: (f: PoseFrame, b: number | null) => void): () => void {
    this.frameCbs.add(cb)
    return () => this.frameCbs.delete(cb)
  }

  onStatus(cb: (s: SourceStatus) => void): () => void {
    this.statusCbs.add(cb)
    return () => this.statusCbs.delete(cb)
  }

  async start(): Promise<void> {
    if (this.running) return
    this.set('starting')

    const modelPath = `/models/pose_landmarker_${this.opts.model}.task`
    try {
      // Ask for the file's header first: a missing model is a clear, fixable
      // state and should not surface as an obscure WebAssembly error.
      const head = await fetch(modelPath, { method: 'HEAD' })
      const type = head.headers.get('content-type') ?? ''
      if (!head.ok || type.includes('text/html')) {
        this.set('modelMissing', `找不到 ${modelPath}`)
        return
      }
    } catch {
      this.set('modelMissing', `讀不到 ${modelPath}`)
      return
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      this.set('noCamera', '這個瀏覽器不支援鏡頭')
      return
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          deviceId: this.opts.deviceId ? { exact: this.opts.deviceId } : undefined,
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
          facingMode: 'user',
        },
      })
    } catch (err) {
      const name = err instanceof DOMException ? err.name : ''
      if (name === 'NotAllowedError' || name === 'SecurityError') this.set('denied', '鏡頭權限沒有開')
      else if (name === 'NotFoundError' || name === 'OverconstrainedError') this.set('noCamera', '找不到鏡頭')
      else this.set('error', err instanceof Error ? err.message : '鏡頭無法啟動')
      return
    }

    const video = document.createElement('video')
    video.playsInline = true
    video.muted = true
    video.srcObject = this.stream
    this.video = video
    try {
      await video.play()
    } catch {
      this.set('error', '鏡頭畫面無法播放')
      return
    }

    try {
      const { PoseLandmarker } = await import('@mediapipe/tasks-vision')
      const create = (delegate: 'GPU' | 'CPU') =>
        PoseLandmarker.createFromOptions(WASM, {
          baseOptions: { modelAssetPath: modelPath, delegate },
          runningMode: 'VIDEO',
          // Two, so that a second person walking into view is noticed and the frame put in doubt.
          numPoses: 2,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        })
      try {
        this.landmarker = await create('GPU')
      } catch {
        this.landmarker = await create('CPU')
      }
    } catch (err) {
      this.set('error', err instanceof Error ? `姿勢模型載入失敗：${err.message}` : '姿勢模型載入失敗')
      return
    }

    const canvas = document.createElement('canvas')
    canvas.width = 32
    canvas.height = 18
    this.probe = canvas.getContext('2d', { willReadFrequently: true })
    this.running = true
    this.set('running')
    this.schedule()
  }

  stop(): void {
    this.running = false
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
    this.landmarker?.close()
    this.landmarker = null
    if (this.video) this.video.srcObject = null
    this.video = null
    this.set('idle')
  }

  private schedule(): void {
    const video = this.video
    if (!this.running || !video) return
    // Prefer the callback that fires once per decoded camera frame; it also
    // tells us when the frame was presented, which is where latency starts.
    if ('requestVideoFrameCallback' in video) {
      video.requestVideoFrameCallback((now, meta) => this.process(now, meta.presentationTime ?? now))
    } else {
      requestAnimationFrame((now) => this.process(now, now))
    }
  }

  private process(now: number, presentedAt: number): void {
    const video = this.video
    const landmarker = this.landmarker
    if (!this.running || !video || !landmarker) return
    if (video.readyState >= 2 && video.currentTime !== this.lastVideoTime && video.videoWidth > 0) {
      this.lastVideoTime = video.currentTime
      // The model insists on strictly increasing timestamps.
      const ts = Math.max(now, this.lastTs + 1)
      this.lastTs = ts
      try {
        const t0 = performance.now()
        const result = landmarker.detectForVideo(video, ts)
        const t1 = performance.now()
        this.inference.add(t1 - t0)
        this.captureToPose.add(t1 - presentedAt)
        this.frameTimes.push(t1)
        const first = result.landmarks[0]
        const frame: PoseFrame = {
          t: ts,
          aspect: video.videoWidth / video.videoHeight,
          people: result.landmarks.length,
          landmarks: first ? first.map((l) => ({ x: l.x, y: l.y, z: l.z, visibility: l.visibility ?? 0 })) : [],
        }
        const brightness = this.measureBrightness(video, t1)
        for (const cb of this.frameCbs) cb(frame, brightness)
      } catch (err) {
        this.running = false
        this.set('error', err instanceof Error ? `姿勢辨識中斷：${err.message}` : '姿勢辨識中斷')
        return
      }
    }
    this.schedule()
  }

  /** Mean luma of a thumbnail, refreshed twice a second. Enough to tell a dim room from a lit one. */
  private measureBrightness(video: HTMLVideoElement, now: number): number | null {
    if (!this.probe) return null
    if (now - this.brightnessAt < 500) return this.brightness
    this.brightnessAt = now
    try {
      this.probe.drawImage(video, 0, 0, 32, 18)
      const { data } = this.probe.getImageData(0, 0, 32, 18)
      let sum = 0
      for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!
      this.brightness = sum / (data.length / 4)
    } catch {
      this.brightness = null
    }
    return this.brightness
  }

  private set(status: SourceStatus, detail: string | null = null): void {
    this.status = status
    this.detail = detail
    for (const cb of this.statusCbs) cb(status)
  }
}
