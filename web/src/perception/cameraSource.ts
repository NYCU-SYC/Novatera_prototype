import type { PoseLandmarker } from '@mediapipe/tasks-vision'
import { PersonPicker } from '@/core/pose/person'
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

/** Reported as the detail of `starting` when the browser has not handed over the camera after a while. */
export const WAITING_FOR_CAMERA = 'waitingForCamera'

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
  private holder: HTMLDivElement | null = null
  private picker = new PersonPicker()
  /** How many human shapes the detector reported in the last frame, background figures included. For diagnosis only. */
  figures = 0
  private lastFrameAt = 0
  private watchdog: ReturnType<typeof setInterval> | null = null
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
    // The browser can sit on this request without answering: a permission
    // question nobody has seen, or a camera that will not start. Say so
    // instead of looking as if nothing is wrong.
    const slow = setTimeout(() => {
      if (this.status === 'starting') this.set('starting', WAITING_FOR_CAMERA)
    }, 8000)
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
      clearTimeout(slow)
      const name = err instanceof DOMException ? err.name : ''
      if (name === 'NotAllowedError' || name === 'SecurityError') this.set('denied', '鏡頭權限沒有開')
      else if (name === 'NotFoundError' || name === 'OverconstrainedError') this.set('noCamera', '找不到鏡頭')
      else this.set('error', err instanceof Error ? err.message : '鏡頭無法啟動')
      return
    }
    clearTimeout(slow)
    if (this.detail === WAITING_FOR_CAMERA) this.set('starting')

    const video = document.createElement('video')
    video.playsInline = true
    video.muted = true
    video.autoplay = true
    video.srcObject = this.stream
    this.video = video
    // A browser pauses a video the moment it is taken out of the page, and a
    // paused video delivers no frames: recognition would stop without any
    // error. The pages that show the picture come and go during a session, so
    // the video is kept in the page at all times (see `park`) and, should it
    // ever be paused anyway, started again at once.
    this.park(video)
    video.addEventListener('pause', this.resume)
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
    for (const track of this.stream.getVideoTracks()) {
      track.addEventListener('ended', () => {
        if (!this.running) return
        this.running = false
        this.set('error', '鏡頭中斷了')
      })
    }
    this.watch()
    this.schedule()
  }

  /**
   * Frames can stop without any error: the video was paused, or the camera
   * went quiet. Once a second this checks that frames are still arriving
   * while the page is in view, tries to restart the picture, and reports a
   * fault if that does not help. A page that is not in view gets no frames
   * from the browser at all; that is not a fault and is left alone.
   */
  private watch(): void {
    this.lastFrameAt = performance.now()
    let visibleSince: number | null = performance.now()
    if (this.watchdog) clearInterval(this.watchdog)
    this.watchdog = setInterval(() => {
      if (!this.running) return
      if (document.visibilityState !== 'visible') {
        visibleSince = null
        return
      }
      const now = performance.now()
      if (visibleSince === null) visibleSince = now
      const stalledMs = now - Math.max(this.lastFrameAt, visibleSince)
      if (stalledMs > 10_000) {
        this.running = false
        this.set('error', '鏡頭畫面停住了')
      } else if (stalledMs > 1500) {
        this.resume()
      }
    }, 1000)
  }

  stop(): void {
    this.running = false
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
    this.landmarker?.close()
    this.landmarker = null
    if (this.video) {
      this.video.removeEventListener('pause', this.resume)
      this.video.srcObject = null
      this.video.remove()
    }
    this.video = null
    if (this.watchdog) clearInterval(this.watchdog)
    this.watchdog = null
    this.holder?.remove()
    this.holder = null
    this.set('idle')
  }

  /**
   * Puts the video where it cannot be seen but still counts as part of the
   * page. A page that shows the picture takes it from here and hands it back
   * when it closes.
   */
  park(video: HTMLVideoElement): void {
    if (!this.holder) {
      const holder = document.createElement('div')
      holder.setAttribute('aria-hidden', 'true')
      holder.dataset.role = 'camera-holder'
      holder.style.cssText = 'position:fixed;left:0;top:0;width:16px;height:9px;overflow:hidden;opacity:0.01;pointer-events:none;z-index:-1'
      document.body.append(holder)
      this.holder = holder
    }
    if (video.parentElement !== this.holder) this.holder.append(video)
  }

  private resume = (): void => {
    const video = this.video
    if (!this.running && this.status !== 'starting') return
    if (!video || !this.stream?.active || !video.paused) return
    void video.play().catch(() => {
      // Nothing more to do here; `watch` reports a picture that stays stopped.
    })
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
        this.lastFrameAt = t1
        // The detector lists every human shape it finds, in no useful order,
        // pictures on the wall included. Follow the person at the station,
        // and count only figures of comparable size as someone else.
        const aspect = video.videoWidth / video.videoHeight
        const poses = result.landmarks.map((pose) => pose.map((l) => ({ x: l.x, y: l.y, z: l.z, visibility: l.visibility ?? 0 })))
        const choice = this.picker.choose(poses, aspect, ts)
        const frame: PoseFrame = {
          t: ts,
          aspect,
          people: choice.index === null ? 0 : 1 + choice.others,
          landmarks: choice.index === null ? [] : poses[choice.index]!,
        }
        this.figures = poses.length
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
