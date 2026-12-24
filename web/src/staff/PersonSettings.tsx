/**
 * 長-12 個人化與無障礙設定. Staff set these for the person; the person never
 * opens a settings page. Each choice saves as it is tapped and takes effect
 * on the station's next screen.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Volume2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useSession } from '@/app/session'
import { api } from '@/data/api'
import type { ClientFile } from '@/data/types'
import { Button, Loaded, Notice, Segmented, Switch, TextInput } from '@/design/kit'
import { useToast } from '@/design/toast'

const ERAS = ['不播音樂', '民國 40 年代', '民國 50 年代', '民國 60 年代', '民國 70 年代']
const PREVIEW = '這一下很穩'

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[4.25rem] flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-ink-100 py-3">
      <div>
        <p className="text-base font-[650] text-ink-900">{label}</p>
        {hint ? <p className="text-sm text-ink-500">{hint}</p> : null}
      </div>
      <div className="flex items-center gap-3">{children}</div>
    </div>
  )
}

export default function PersonSettings() {
  const { id } = useParams()
  const qc = useQueryClient()
  const toast = useToast()
  const role = useSession((s) => s.me?.role)
  const q = useQuery({ queryKey: ['client', id], queryFn: () => api.get<ClientFile>(`/clients/${id}`) })
  const [name, setName] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: (patch: Partial<ClientFile>) => api.patch<ClientFile>(`/clients/${id}`, patch),
    onSuccess: (data) => qc.setQueryData(['client', id], (old: ClientFile | undefined) => ({ ...old, ...data })),
    onError: (e) => toast.fail(e),
  })

  function listen(c: ClientFile) {
    // Uses the device's own voice, the same one the station speaks with.
    try {
      const u = new SpeechSynthesisUtterance(`${c.addressAs}，${PREVIEW}。`)
      u.lang = 'zh-TW'
      u.rate = c.speechRate === 'slow' ? 0.8 : 0.95
      u.volume = c.volume ?? 0.8
      window.speechSynthesis.cancel()
      window.speechSynthesis.speak(u)
    } catch {
      toast.fail(new Error('這台裝置沒有可用的合成語音，無法試聽。'))
    }
  }

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-6">
      <Link to="/staff" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-[600] text-ink-600 hover:text-ink-900">
        <ArrowLeft className="size-4" aria-hidden />
        回今日名單
      </Link>
      <Loaded query={q}>
        {(c) => {
          const therapist = role === 'therapist'
          const volume = c.volume ?? 0.8
          const volumeStep = volume < 0.45 ? 'low' : volume < 0.85 ? 'mid' : 'high'
          return (
            <>
              <h1 className="mt-2 text-2xl text-ink-900">{c.addressAs}的設定</h1>
              <p className="mt-1 text-sm text-ink-600">點選即儲存，訓練站的下一個畫面生效。</p>
              <div className="mt-5 grid gap-x-10 md:grid-cols-2">
                <div>
                  <Row label="稱呼" hint="訓練站會這樣叫他">
                    <TextInput
                      aria-label="稱呼"
                      className="w-40"
                      maxLength={12}
                      value={name ?? c.addressAs}
                      onChange={(e) => setName(e.target.value)}
                      onBlur={() => {
                        const v = (name ?? '').trim()
                        if (v && v !== c.addressAs) save.mutate({ addressAs: v })
                        setName(null)
                      }}
                    />
                  </Row>
                  <Row label="語言" hint={c.language === 'nan' ? '台語語音要看這台訓練站有沒有台語合成語音；沒有時會用國語念，字幕不變' : undefined}>
                    <Segmented label="語言" size="lg" value={c.language ?? 'zh'} options={[{ value: 'zh', label: '國語' }, { value: 'nan', label: '台語' }]} onChange={(v) => save.mutate({ language: v })} />
                  </Row>
                  <Row label="語速">
                    <Segmented label="語速" size="lg" value={c.speechRate ?? 'normal'} options={[{ value: 'slow', label: '慢' }, { value: 'normal', label: '標準' }]} onChange={(v) => save.mutate({ speechRate: v })} />
                  </Row>
                  <Row label="音量">
                    <Segmented
                      label="音量"
                      size="lg"
                      value={volumeStep}
                      options={[{ value: 'low', label: '小' }, { value: 'mid', label: '中' }, { value: 'high', label: '大' }]}
                      onChange={(v) => save.mutate({ volume: v === 'low' ? 0.35 : v === 'mid' ? 0.7 : 1 })}
                    />
                    <Button icon={<Volume2 className="size-4" aria-hidden />} onClick={() => listen(c)}>
                      試聽
                    </Button>
                  </Row>
                  <Row label="字幕大小">
                    <Segmented label="字幕大小" size="lg" value={c.captionSize ?? 'large'} options={[{ value: 'large', label: '大' }, { value: 'xlarge', label: '特大' }]} onChange={(v) => save.mutate({ captionSize: v })} />
                  </Row>
                </div>
                <div>
                  <Row label="高對比" hint="深色背景、粗字，視力較弱時使用">
                    <Switch label="高對比" checked={!!c.highContrast} onChange={(v) => save.mutate({ highContrast: v })} />
                  </Row>
                  <Row label="鏡像畫面" hint="像照鏡子一樣，舉右手、畫面右邊動">
                    <Switch label="鏡像畫面" checked={c.mirror !== false} onChange={(v) => save.mutate({ mirror: v })} />
                  </Row>
                  <Row label="音樂年代" hint="目前只記錄偏好：系統還沒有內建音樂">
                    <select aria-label="音樂年代" className="min-h-12 rounded-md border border-ink-200 bg-white px-3 text-base" value={c.musicEra ?? ERAS[0]} onChange={(e) => save.mutate({ musicEra: e.target.value === ERAS[0] ? null : e.target.value })}>
                      {ERAS.map((e) => (
                        <option key={e}>{e}</option>
                      ))}
                    </select>
                  </Row>
                  <Row label="患側" hint={therapist ? undefined : '由治療師設定'}>
                    {therapist ? (
                      <Segmented label="患側" size="lg" value={c.affectedSide ?? 'none'} options={[{ value: 'none', label: '無' }, { value: 'left', label: '左' }, { value: 'right', label: '右' }]} onChange={(v) => save.mutate({ affectedSide: v })} />
                    ) : (
                      <span className="text-sm text-ink-500">人員不能更改</span>
                    )}
                  </Row>
                  <Row label="提示頻率" hint={therapist ? undefined : '由治療師設定'}>
                    {therapist ? (
                      <Segmented label="提示頻率" size="lg" value={c.cueFrequency ?? 'standard'} options={[{ value: 'few', label: '少' }, { value: 'standard', label: '標準' }, { value: 'many', label: '多' }]} onChange={(v) => save.mutate({ cueFrequency: v })} />
                    ) : (
                      <span className="text-sm text-ink-500">人員不能更改</span>
                    )}
                  </Row>
                </div>
              </div>

              <div className="mt-6">
                <p className="text-sm font-[650] text-ink-700">預覽字幕</p>
                <div className={`mt-2 grid place-items-center rounded-lg px-6 py-8 text-center ${c.highContrast ? 'bg-ink-950 text-white' : 'bg-white text-ink-900 border border-ink-100'}`}>
                  <p className="font-[700]" style={{ fontSize: c.captionSize === 'xlarge' ? '3.25rem' : '2.5rem', lineHeight: 1.2 }}>
                    {PREVIEW}
                  </p>
                </div>
              </div>
              <div className="mt-4">
                <Notice>音量不能關到 0：訓練的指令靠語音或提示音帶出。聽力不便時，請把字幕設為「特大」、音量調「小」。</Notice>
              </div>
            </>
          )
        }}
      </Loaded>
    </div>
  )
}
