/**
 * DEVELOPMENT ROUTE. Not part of production builds.
 *
 * Runs the real station screens, rules and session flow against the replay
 * harness (a stick figure in place of camera and pose model) with a made-up
 * person and plan. Used to review every screen and to drive automated tests.
 * Nothing here is a real record, and nothing here shows the pose model working.
 */
import { useEffect, useMemo, useState } from 'react'
import { DEFAULT_PARAMS } from '@/core/params'
import type { SessionContext, StationConfig } from '@/core/session/director'
import type { SessionRecord } from '@/core/session/types'
import { autoActor, ReplayPoseSource } from '@/perception/replaySource'
import { StationApp } from '@/station/StationApp'
import { StationRuntime, type StationAlert } from '@/station/runtime/StationRuntime'

declare global {
  interface Window {
    __station?: { runtime: StationRuntime; alerts: StationAlert[]; records: SessionRecord[]; begin: () => void }
  }
}

function fixture(q: URLSearchParams): SessionContext {
  return {
    client: {
      id: 'demo-wang', addressAs: q.get('name') ?? '王伯伯', photoUrl: null, language: 'zh', speechRate: 'normal', volume: 0.8,
      captionSize: 'large', highContrast: q.get('contrast') === 'high', mirror: true, affectedSide: 'none', raiseLevel: 'shoulder',
      sentenceLength: 'standard', promptWaitMs: 6000, cueFrequency: 'standard', lifeGoal: '自己拿櫃子上的碗',
      needsOnboarding: q.get('onboarding') === '1', sessionsCompleted: Number(q.get('sessions') ?? 1),
    },
    plan: {
      id: 'demo-plan', version: 1, standingPermit: false, maxMinutes: 15, estimatedMinutes: 12,
      items: [
        { exerciseId: 'arm-abduction', reps: Number(q.get('reps') ?? 4), sets: 2, side: 'both', target: { left: 80, right: 80 } },
        { exerciseId: 'hand-to-head', reps: 3, sets: 1, side: 'both', target: {} },
        { exerciseId: 'trunk-side-bend', reps: 3, sets: 1, side: 'both', target: {} },
        { exerciseId: 'seated-marching', reps: 4, sets: 1, side: 'both', target: {} },
      ],
    },
    history: {},
    weekStamps: [true, true, false, true, false, false, false],
  }
}

export default function StationReplay() {
  const q = useMemo(() => new URLSearchParams(window.location.search), [])
  const [runtime, setRuntime] = useState<StationRuntime | null>(null)

  useEffect(() => {
    const station: StationConfig = {
      mode: q.get('mode') === 'home' ? 'home' : 'institution',
      orgName: '示範日照中心',
      distance: q.get('distance') === 'table' ? 'table' : 'far',
      buttons: q.get('buttons') === 'three' ? 'three' : 'one',
      gestureStop: false,
      demoData: true,
    }
    const alerts: StationAlert[] = []
    const records: SessionRecord[] = []
    const source = new ReplayPoseSource(() => null)
    const rt = new StationRuntime(source, station, DEFAULT_PARAMS, {
      alert: (a) => alerts.push(a),
      clearAlert: () => undefined,
      saveRecord: (r) => records.push(r),
      patchProfile: () => undefined,
      status: () => undefined,
    })
    source.setActor(
      autoActor(() => rt.director.view, {
        answers: q.get('answers') !== '0',
        effort: Number(q.get('effort') ?? 1),
        shrug: Number(q.get('shrug') ?? 0),
        leaveAfterMs: q.has('leave') ? Number(q.get('leave')) : undefined,
      }),
    )
    const begin = () => rt.begin(fixture(q))
    window.__station = { runtime: rt, alerts, records, begin }
    let alive = true
    void rt.start().then(() => {
      if (!alive) return
      setRuntime(rt)
      if (q.get('autostart') !== '0') begin()
    })
    return () => {
      alive = false
      rt.stop()
    }
  }, [q])

  return runtime ? <StationApp runtime={runtime} /> : null
}
