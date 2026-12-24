/**
 * What the staff app knows right now: each station's status, the open alerts,
 * and whether this device is connected. Fed by the live link, with a plain
 * fetch as the fallback whenever the link reconnects.
 */
import { create } from 'zustand'
import { api, credentials } from '@/data/api'
import { LiveLink, type LiveState } from '@/data/live'
import type { AlertItem, StationStatus } from '@/data/types'

interface StaffLive {
  link: LiveState
  stations: Record<string, StationStatus>
  alerts: AlertItem[]
  resolutions: { orange: string[]; red: string[] }
  sceneChecks: Record<string, { readable: boolean; items: { key: string; label: string; value: boolean | null }[]; note: string; at: number }>
  loadAlerts(): Promise<void>
}

export const useStaffLive = create<StaffLive>((set) => ({
  link: 'connecting',
  stations: {},
  alerts: [],
  resolutions: { orange: [], red: [] },
  sceneChecks: {},
  async loadAlerts() {
    try {
      const out = await api.get<{ alerts: AlertItem[]; resolutions: StaffLive['resolutions'] }>('/alerts')
      set({ alerts: out.alerts, resolutions: out.resolutions })
    } catch {
      /* the banner already says we are offline */
    }
  },
}))

let link: LiveLink | null = null
let users = 0

/** Starts the live link the first time a page needs it and stops it when the last one leaves. */
export function attachStaffLive(): () => void {
  users += 1
  if (!link) {
    link = new LiveLink('/ws/staff', () => credentials.get('staff'))
    link.onState((state) => {
      useStaffLive.setState({ link: state })
      if (state === 'online') void useStaffLive.getState().loadAlerts()
    })
    link.on((msg) => {
      const s = useStaffLive.getState()
      switch (msg.type) {
        case 'snapshot': {
          const stations: Record<string, StationStatus> = {}
          for (const st of (msg.stations as StationStatus[]) ?? []) stations[st.stationId] = st
          useStaffLive.setState({ stations })
          break
        }
        case 'station': {
          const st = msg.station as StationStatus
          useStaffLive.setState({ stations: { ...s.stations, [st.stationId]: st } })
          break
        }
        case 'sceneCheck':
          useStaffLive.setState({ sceneChecks: { ...s.sceneChecks, [String(msg.stationId)]: { ...(msg.result as StaffLive['sceneChecks'][string]), at: Date.now() } } })
          break
        case 'alert':
        case 'alertAck':
        case 'alertResolved':
        case 'alertEscalated':
        case 'sessionSaved':
          // The list is small; reloading it keeps every device showing the same thing.
          void s.loadAlerts()
          break
      }
    })
    link.connect()
    void useStaffLive.getState().loadAlerts()
  }
  return () => {
    users -= 1
    if (users <= 0 && link) {
      link.close()
      link = null
      users = 0
    }
  }
}

export const STAGE_TEXT: Record<string, string> = {
  standby: '待機中',
  checkin: '報到中',
  onboarding: '第一次使用說明',
  precheck: '訓練前確認',
  plan: '說明今天的內容',
  positioning: '調整位置',
  warmup: '暖身中',
  turnChair: '等待轉椅子',
  demo: '看示範',
  training: '主訓練',
  rest: '休息中',
  cooldown: '緩和中',
  summary: '今日成果',
  trend: '看進步',
  postcheck: '訓練後確認',
  blocked: '今天不開始',
}

export function stageLine(s: StationStatus): string {
  const stage = s.stage ?? 'standby'
  if ((stage === 'demo' || stage === 'training' || stage === 'rest') && s.exerciseIndex && s.exerciseCount) {
    const where = `第 ${s.exerciseIndex} 個動作，共 ${s.exerciseCount} 個`
    return stage === 'rest' ? `休息中｜${where}` : `主訓練：${where}`
  }
  return STAGE_TEXT[stage] ?? stage
}
