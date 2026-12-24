/**
 * DEVELOPMENT ROUTE. Not part of production builds.
 *
 * The real station shell (pairing, live link, alerts, records, closing page)
 * with the replay stick figure standing in for the camera and pose model.
 * It exists so the whole chain from the staff app to the therapist's report
 * can be exercised automatically where no camera or model file is available.
 * Every record it produces is stored as demonstration data.
 */
import { useCallback } from 'react'
import { autoActor, ReplayPoseSource } from '@/perception/replaySource'
import StationShell, { type MakeSource } from '@/station/StationShell'

export default function StationLiveReplay() {
  const makeSource = useCallback<MakeSource>((getView) => {
    const q = new URLSearchParams(window.location.search)
    const source = new ReplayPoseSource(() => null)
    source.setActor(autoActor(getView, { answers: q.get('answers') !== '0', effort: Number(q.get('effort') ?? 1), shrug: Number(q.get('shrug') ?? 0) }))
    return source
  }, [])
  return <StationShell makeSource={makeSource} />
}
