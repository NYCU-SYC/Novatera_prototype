/**
 * Pose data as it flows through the fast loop.
 *
 * Coordinates follow MediaPipe: x and y are normalised to the image (x grows
 * to the image's right, y grows downward), and "left"/"right" always mean the
 * person's own left and right. Mirroring is a display concern and never
 * touches these numbers.
 */
export interface Landmark {
  x: number
  y: number
  /** Depth relative to the hips; smaller is closer to the camera. Noisy with one RGB camera. */
  z: number
  /** 0..1, the model's own estimate that the point is visible and inside the image. */
  visibility: number
}

export interface PoseFrame {
  /** Monotonic timestamp in milliseconds. */
  t: number
  /** The 33 BlazePose landmarks, or an empty array when nobody was found. */
  landmarks: Landmark[]
  /** Width / height of the source image; needed to turn normalised points into true angles. */
  aspect: number
  /** How many people the detector saw. More than one puts the frame in doubt. */
  people: number
}

/** BlazePose landmark indices that the product uses. */
export const LM = {
  nose: 0,
  leftEye: 2,
  rightEye: 5,
  leftEar: 7,
  rightEar: 8,
  mouthLeft: 9,
  mouthRight: 10,
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftIndex: 19,
  rightIndex: 20,
  leftHip: 23,
  rightHip: 24,
  leftKnee: 25,
  rightKnee: 26,
  leftAnkle: 27,
  rightAnkle: 28,
} as const

export type LandmarkName = keyof typeof LM

export type Side = 'left' | 'right'

export const SIDES: readonly Side[] = ['left', 'right']

export function sideLandmark(side: Side, part: 'Shoulder' | 'Elbow' | 'Wrist' | 'Hip' | 'Knee' | 'Ankle' | 'Ear' | 'Index'): number {
  return LM[`${side}${part}` as LandmarkName]
}

/** A 2D point in aspect-corrected units: x is multiplied by the aspect ratio so distances and angles are true. */
export interface Vec2 {
  x: number
  y: number
}
