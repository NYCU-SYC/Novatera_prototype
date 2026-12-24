/**
 * The staff device's own alarm. A red alert rings and vibrates until someone
 * answers it; an orange one chimes once and reminds again after two minutes.
 * Browsers only allow sound after the person has touched the page, which has
 * always happened by the time staff are signed in.
 */
let ctx: AudioContext | null = null
let ringing: ReturnType<typeof setInterval> | null = null

function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext()
    if (ctx.state === 'suspended') void ctx.resume()
    return ctx
  } catch {
    return null
  }
}

function tone(freq: number, at: number, ms: number, gain = 0.25): void {
  const a = audio()
  if (!a) return
  const osc = a.createOscillator()
  const g = a.createGain()
  osc.frequency.value = freq
  osc.type = 'sine'
  g.gain.setValueAtTime(0, a.currentTime + at)
  g.gain.linearRampToValueAtTime(gain, a.currentTime + at + 0.02)
  g.gain.linearRampToValueAtTime(0, a.currentTime + at + ms / 1000)
  osc.connect(g).connect(a.destination)
  osc.start(a.currentTime + at)
  osc.stop(a.currentTime + at + ms / 1000 + 0.05)
}

export function unlockAlarm(): void {
  audio()
}

export function chime(): void {
  tone(660, 0, 180)
  tone(880, 0.2, 260)
  navigator.vibrate?.(200)
}

export function setRinging(on: boolean): void {
  if (on && !ringing) {
    const ring = () => {
      tone(880, 0, 220, 0.4)
      tone(880, 0.3, 220, 0.4)
      tone(1100, 0.6, 320, 0.4)
      navigator.vibrate?.([300, 150, 300, 150, 500])
    }
    ring()
    ringing = setInterval(ring, 2500)
  } else if (!on && ringing) {
    clearInterval(ringing)
    ringing = null
    navigator.vibrate?.(0)
  }
}
