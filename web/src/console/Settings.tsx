/**
 * 機構設定: the clinical sign-off, feature switches, tunable values,
 * stations and accounts. Anything that changes what an elder experiences is
 * the therapist's to decide; the manager runs devices and accounts.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { useState } from 'react'
import { useSession } from '@/app/session'
import { api } from '@/data/api'
import { dayLabel } from '@/data/format'
import type { StationInfo } from '@/data/types'
import { Button, Dialog, Field, Loaded, Notice, PageTitle, Segmented, Select, Switch, Tag, TextInput, Unvalidated } from '@/design/kit'
import { useToast } from '@/design/toast'

interface Param { key: string; label: string; value: number; default: number; unit: string; status: 'assumption' | 'clinician'; source: string; min: number; max: number; changed: boolean }
interface Feature { key: string; label: string; phase: number; elderFacing: boolean; enabled: boolean; built?: boolean }
interface SettingsData {
  org: { id: string; name: string; phone: string | null; demoMode: boolean }
  params: Param[]
  features: Feature[]
  signoff: { signerName: string; licenceNo: string | null; signedAt: string } | null
  realClients: number
  llm: { configured: boolean }
  role: 'admin' | 'therapist' | 'staff'
}
type Section = 'signoff' | 'features' | 'params' | 'stations' | 'accounts'

export default function SettingsPage() {
  const qc = useQueryClient()
  const toast = useToast()
  const refreshMe = useSession((s) => s.refresh)
  const [section, setSection] = useState<Section>('signoff')
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') })
  const changed = (out?: { backToDemo?: boolean }) => {
    void qc.invalidateQueries({ queryKey: ['settings'] })
    void refreshMe()
    if (out?.backToDemo) toast.fail(new Error('這項變更讓原本的簽核失效，系統已回到示範模式。請重新簽核。'))
  }
  return (
    <>
      <PageTitle title="機構設定" />
      <div className="mt-5">
        <Segmented label="設定分區" value={section} onChange={setSection} options={[{ value: 'signoff', label: '臨床簽核' }, { value: 'features', label: '功能開關' }, { value: 'params', label: '參數' }, { value: 'stations', label: '訓練站' }, { value: 'accounts', label: '機構與帳號' }]} />
      </div>
      <Loaded query={q}>
        {(d) => (
          <div className="mt-6">
            {section === 'signoff' ? <Signoff d={d} onChange={changed} /> : null}
            {section === 'features' ? <Features d={d} onChange={changed} /> : null}
            {section === 'params' ? <Params d={d} onChange={changed} /> : null}
            {section === 'stations' ? <Stations admin={d.role === 'admin'} /> : null}
            {section === 'accounts' ? <Accounts d={d} onChange={changed} /> : null}
          </div>
        )}
      </Loaded>
    </>
  )
}

function Signoff({ d, onChange }: { d: SettingsData; onChange: (o?: { backToDemo?: boolean }) => void }) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [licence, setLicence] = useState('')
  const [agree, setAgree] = useState(false)
  const clinical = d.params.filter((p) => p.status === 'clinician')
  const risky = d.features.filter((f) => f.enabled && f.elderFacing)
  const sign = useMutation({
    mutationFn: () => api.post('/settings/signoff', { signerName: name, licenceNo: licence, confirm: agree }),
    onSuccess: () => { toast.done('已簽核，系統離開示範模式'); onChange() },
    onError: (e) => toast.fail(e),
  })
  return (
    <div className="max-w-3xl">
      {d.org.demoMode ? (
        <Notice tone="adjust" title="目前是示範模式">臨床參數與長者會用到的未驗證功能，還沒有經職能治療師簽核。簽核前只能使用示範個案，所有畫面都會標示「示範模式」。</Notice>
      ) : (
        <Notice tone="good" title={`已由 ${d.signoff?.signerName ?? ''} 簽核`}>{d.signoff ? `${dayLabel(d.signoff.signedAt)}｜執業執照 ${d.signoff.licenceNo ?? '—'}` : ''}。之後只要更動任何一項臨床參數，或開啟簽核時沒有涵蓋的長者端功能，簽核就會失效並回到示範模式。</Notice>
      )}
      <h2 className="mt-8 text-lg text-ink-900">簽核涵蓋的內容</h2>
      <p className="mt-1 text-sm leading-relaxed text-ink-600">簽核表示一位具職能治療師資格的人員已經逐項看過下列數值與功能，並同意在本機構使用。這是專業判斷，系統無法代為完成。</p>
      <h3 className="mt-5 text-sm font-[650] text-ink-600">臨床參數（{clinical.length} 項，可在「參數」分區調整）</h3>
      <ul className="mt-2 grid gap-x-8 text-sm sm:grid-cols-2">
        {clinical.map((p) => (<li key={p.key} className="flex justify-between gap-4 border-b border-ink-100 py-1.5"><span className="text-ink-700">{p.label}</span><span className="tabular font-[650] text-ink-900">{p.value} {p.unit}</span></li>))}
      </ul>
      <h3 className="mt-5 text-sm font-[650] text-ink-600">目前開啟、長者會用到的未驗證功能（{risky.length} 項）</h3>
      <ul className="mt-2 text-sm text-ink-800">{risky.length ? risky.map((f) => (<li key={f.key} className="border-b border-ink-100 py-1.5">{f.label}</li>)) : <li className="py-1.5 text-ink-500">沒有</li>}</ul>
      {d.role === 'therapist' ? (
        <div className="mt-6 grid max-w-md gap-4">
          <Field label="治療師姓名">{(id) => <TextInput id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />}</Field>
          <Field label="執業執照字號">{(id) => <TextInput id={id} value={licence} onChange={(e) => setLicence(e.target.value)} maxLength={40} />}</Field>
          <label className="flex items-start gap-3 text-sm leading-relaxed text-ink-800"><input type="checkbox" className="mt-1 size-5 accent-leaf-700" checked={agree} onChange={(e) => setAgree(e.target.checked)} />我已逐項確認上面的臨床參數與功能，同意在本機構用於真實個案。</label>
          <Button tone="primary" disabled={!name.trim() || !licence.trim() || !agree} busy={sign.isPending} onClick={() => sign.mutate()}>{d.org.demoMode ? '簽核並離開示範模式' : '重新簽核'}</Button>
        </div>
      ) : (
        <p className="mt-6 text-sm text-ink-600">簽核需要以治療師帳號登入。</p>
      )}
    </div>
  )
}

function Features({ d, onChange }: { d: SettingsData; onChange: (o?: { backToDemo?: boolean }) => void }) {
  const toast = useToast()
  const set = useMutation({ mutationFn: (v: { key: string; enabled: boolean }) => api.put<{ backToDemo: boolean }>(`/settings/features/${v.key}`, { enabled: v.enabled }), onSuccess: onChange, onError: (e) => toast.fail(e) })
  return (
    <div className="max-w-3xl">
      <p className="text-sm leading-relaxed text-ink-600">這些功能都已經做出來，但還沒有和真實使用者完成驗證，所以每一項都能單獨關閉，出現的地方也會標示「尚未驗證」。長者會用到的功能由治療師決定開關。</p>
      <ul className="mt-4 divide-y divide-ink-100 border-y border-ink-100">
        {d.features.map((f) => {
          const locked = f.built === false || (f.elderFacing && d.role !== 'therapist')
          return (
            <li key={f.key} className="flex items-center gap-4 py-3.5">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-[650] text-ink-900">{f.label}{f.built === false ? <Tag tone="unclear">尚未完成</Tag> : <Unvalidated />}{f.elderFacing ? <Tag tone="info">長者會用到</Tag> : null}</p>
                <p className="mt-0.5 text-sm text-ink-600">
                  {f.key === 'llmNarrative' || f.key === 'llmSummary' || f.key === 'aiCoach' ? (d.llm.configured ? '語言模型已設定。送出的只有去識別化的數字。' : '伺服器尚未設定語言模型：開啟後仍會使用固定句型與規則回答。') : f.key === 'vlmSceneCheck' ? '需要機構內的本機視覺模型；影像不會離開機構網路。' : f.key === 'vlmPostureCoach' ? '長者做動作時，本機視覺模型看單張畫面，用一句話提醒姿勢該怎麼做。只能依據動作庫的要領，說出口前會核對；影像不儲存、不離開機構網路。需要先設定本機視覺模型（scripts/setup-vlm.sh）。尚未驗證。' : f.key === 'voiceKeyword' ? '只在瀏覽器支援「裝置內語音辨識」時運作；不支援時不會啟動，也不會改用雲端辨識。' : f.key === 'gestureStop' ? '雙手在胸前交叉 2 秒視為喊停。另需在各訓練站個別開啟。' : `Roadmap 第 ${f.phase} 階段功能`}
                </p>
              </div>
              <Switch label={f.label} checked={f.enabled} disabled={locked || set.isPending} onChange={(v) => set.mutate({ key: f.key, enabled: v })} />
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Params({ d, onChange }: { d: SettingsData; onChange: (o?: { backToDemo?: boolean }) => void }) {
  const toast = useToast()
  const [kind, setKind] = useState<'clinician' | 'assumption'>('clinician')
  const [draft, setDraft] = useState<Record<string, string>>({})
  const set = useMutation({ mutationFn: (v: { key: string; value: number | null }) => api.put<{ backToDemo: boolean }>(`/settings/params/${v.key}`, { value: v.value }), onSuccess: (o, v) => { setDraft((x) => { const n = { ...x }; delete n[v.key]; return n }); onChange(o) }, onError: (e) => toast.fail(e) })
  const rows = d.params.filter((p) => p.status === kind)
  const editable = (p: Param) => (p.status === 'clinician' ? d.role === 'therapist' : d.role !== 'staff')
  return (
    <div>
      <Segmented label="參數類別" value={kind} onChange={setKind} options={[{ value: 'clinician', label: `臨床參數（${d.params.filter((p) => p.status === 'clinician').length}）` }, { value: 'assumption', label: `產品設計假設（${d.params.filter((p) => p.status === 'assumption').length}）` }]} />
      <p className="mt-3 max-w-3xl text-sm leading-relaxed text-ink-600">{kind === 'clinician' ? '這些數值決定訓練強度、休息與代償門檻，需要職能治療師確認。目前的預設值是開發用的起始值，不是臨床建議。更動任何一項都會讓簽核失效。' : '這些數值是產品設計上的假設（等待時間、提示頻率等），來源欄位標出依據。可以調整，不影響臨床簽核。'}</p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[44rem] border-collapse text-left text-sm">
          <thead><tr className="border-b border-ink-200 text-ink-500">{['項目', '目前值', '預設', '可調範圍', '依據', ''].map((h) => (<th key={h} scope="col" className="py-2 pr-4 font-[650]">{h}</th>))}</tr></thead>
          <tbody>
            {rows.map((p) => {
              const text = draft[p.key]
              const n = text === undefined ? null : Number(text)
              const bad = n !== null && (Number.isNaN(n) || n < p.min || n > p.max)
              return (
                <tr key={p.key} className="border-b border-ink-100">
                  <td className="py-2 pr-4 text-ink-900">{p.label}{p.changed ? <Tag tone="info" className="ml-2">已調整</Tag> : null}</td>
                  <td className="py-2 pr-4"><span className="flex items-center gap-1.5"><TextInput aria-label={p.label} inputMode="decimal" disabled={!editable(p)} className={clsx('tabular !min-h-9 w-24', bad && 'border-vermilion-600')} value={text ?? String(p.value)} onChange={(e) => setDraft((x) => ({ ...x, [p.key]: e.target.value }))} /><span className="text-ink-500">{p.unit}</span></span></td>
                  <td className="tabular py-2 pr-4 text-ink-600">{p.default}</td>
                  <td className="tabular py-2 pr-4 text-ink-600">{p.min}–{p.max}</td>
                  <td className="py-2 pr-4 text-ink-600">{p.source}</td>
                  <td className="py-2 text-right">
                    {text !== undefined && n !== p.value ? <Button tone="primary" disabled={bad} busy={set.isPending && set.variables?.key === p.key} onClick={() => set.mutate({ key: p.key, value: n })}>儲存</Button> : p.changed && editable(p) ? <Button tone="ghost" onClick={() => set.mutate({ key: p.key, value: null })}>回復預設</Button> : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Stations({ admin }: { admin: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: ['stations'], queryFn: () => api.get<{ stations: StationInfo[] }>('/stations') })
  const [name, setName] = useState('')
  const [code, setCode] = useState<{ name: string; code: string } | null>(null)
  const refresh = () => void qc.invalidateQueries({ queryKey: ['stations'] })
  const create = useMutation({ mutationFn: () => api.post<{ station: StationInfo; pairCode: string }>('/stations', { name }), onSuccess: (o) => { setCode({ name: o.station.name, code: o.pairCode }); setName(''); refresh() }, onError: (e) => toast.fail(e) })
  const repair = useMutation({ mutationFn: (s: StationInfo) => api.post<{ pairCode: string }>(`/stations/${s.id}/pair-code`).then((o) => ({ name: s.name, code: o.pairCode })), onSuccess: (o) => { setCode(o); refresh() }, onError: (e) => toast.fail(e) })
  const patch = useMutation({ mutationFn: (v: { id: string; body: Record<string, unknown> }) => api.patch(`/stations/${v.id}`, v.body), onSuccess: refresh, onError: (e) => toast.fail(e) })
  return (
    <div className="max-w-4xl">
      <Loaded query={q}>
        {(d) => (
          <ul className="divide-y divide-ink-100 border-y border-ink-100">
            {d.stations.length === 0 ? <li className="py-8 text-center text-ink-600">還沒有訓練站。</li> : null}
            {d.stations.map((s) => (
              <li key={s.id} className="py-4">
                <div className="flex flex-wrap items-center gap-3">
                  <p className="text-lg font-[650] text-ink-900">{s.name}</p>
                  <Tag tone={s.online ? 'good' : s.paired ? 'unclear' : 'adjust'}>{s.online ? '連線中' : s.paired ? '已配對，目前離線' : '尚未配對'}</Tag>
                  {admin ? <Button className="ml-auto" onClick={() => repair.mutate(s)}>{s.paired ? '重新配對（原裝置會登出）' : '產生配對碼'}</Button> : null}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-8 gap-y-3 text-sm">
                  <label className="flex items-center gap-2 text-ink-700">觀看距離<Select className="!min-h-10 w-40" value={s.distance} onChange={(e) => patch.mutate({ id: s.id, body: { distance: e.target.value } })}><option value="far">電視，2–3 公尺</option><option value="table">平板，伸手可及</option></Select></label>
                  <label className="flex items-center gap-2 text-ink-700">實體按鈕<Select className="!min-h-10 w-44" value={s.buttons} onChange={(e) => patch.mutate({ id: s.id, body: { buttons: e.target.value } })}><option value="one">一顆（按了就停）</option><option value="three">三顆（休息、會痛、求助）</option></Select></label>
                  <span className="flex items-center gap-2 text-ink-700">停止手勢<Unvalidated label="實驗性" /><Switch label="停止手勢" checked={s.gestureStop} onChange={(v) => patch.mutate({ id: s.id, body: { gestureStop: v } })} /></span>
                  <span className="flex items-center gap-2 text-ink-700">語音關鍵詞<Unvalidated label="實驗性" /><Switch label="語音關鍵詞" checked={s.voiceKeyword} onChange={(v) => patch.mutate({ id: s.id, body: { voiceKeyword: v } })} /></span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      <p className="mt-3 text-xs leading-relaxed text-ink-500">實體按鈕與主動詢問永遠有效。停止手勢與語音關鍵詞是額外的實驗性方式，還要在「功能開關」開啟才會生效。設定變更會在訓練站回到待機時套用。</p>
      {admin ? (
        <div className="mt-6 flex items-end gap-2">
          <Field label="新增訓練站" className="w-56">{(id) => <TextInput id={id} placeholder="例如：4 號站" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />}</Field>
          <Button tone="primary" disabled={!name.trim()} busy={create.isPending} onClick={() => create.mutate()}>新增並產生配對碼</Button>
        </div>
      ) : <p className="mt-6 text-sm text-ink-600">新增訓練站與配對需要機構主管帳號。</p>}
      <Dialog open={!!code} onClose={() => setCode(null)} title={`${code?.name ?? ''}的配對碼`} footer={<Button tone="primary" onClick={() => setCode(null)}>好</Button>}>
        <p className="text-sm text-ink-600">在要當訓練站的裝置上開啟本系統的「訓練站」，輸入這組碼。15 分鐘內有效，只能用一次，也只顯示這一次。</p>
        <p className="tabular mt-5 select-all rounded-md bg-mist py-5 text-center text-4xl font-[700] tracking-[0.3em] text-ink-900">{code?.code}</p>
      </Dialog>
    </div>
  )
}

interface Account { id: string; email: string; name: string; role: 'admin' | 'therapist' | 'staff'; active: boolean; mustChangePassword: boolean }
const ROLE = { admin: '機構主管', therapist: '治療師', staff: '現場人員' } as const

function Accounts({ d, onChange }: { d: SettingsData; onChange: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const admin = d.role === 'admin'
  const me = useSession((s) => s.me)
  const users = useQuery({ queryKey: ['users'], queryFn: () => api.get<{ users: Account[] }>('/users'), enabled: admin })
  const [org, setOrg] = useState({ name: d.org.name, phone: d.org.phone ?? '' })
  const [form, setForm] = useState({ email: '', displayName: '', role: 'staff', password: '' })
  const saveOrg = useMutation({ mutationFn: () => api.patch('/settings/org', org), onSuccess: () => { toast.done('已儲存'); onChange() }, onError: (e) => toast.fail(e) })
  const refresh = () => void qc.invalidateQueries({ queryKey: ['users'] })
  const create = useMutation({ mutationFn: () => api.post('/users', form), onSuccess: () => { setForm({ email: '', displayName: '', role: 'staff', password: '' }); refresh(); toast.done('帳號已建立') }, onError: (e) => toast.fail(e) })
  const patch = useMutation({ mutationFn: (v: { id: string; active: boolean }) => api.patch(`/users/${v.id}`, { active: v.active }), onSuccess: refresh, onError: (e) => toast.fail(e) })
  // Forgotten password: a one-time password is made and shown here once. It is not kept anywhere it can be read again.
  const [resetting, setResetting] = useState<Account | null>(null)
  const [oneTime, setOneTime] = useState<string | null>(null)
  const reset = useMutation({ mutationFn: (id: string) => api.post<{ temporaryPassword: string }>(`/users/${id}/reset-password`), onSuccess: (out) => { setOneTime(out.temporaryPassword); refresh() }, onError: (e) => toast.fail(e) })
  const closeReset = () => { setResetting(null); setOneTime(null) }
  if (!admin) return <Notice>機構資料與帳號由機構主管管理。目前有 {d.realClients} 位真實個案。</Notice>
  return (
    <div className="grid max-w-3xl gap-10">
      <section>
        <h2 className="text-lg text-ink-900">機構資料</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field label="機構名稱" hint="會顯示在訓練站的待機畫面">{(id) => <TextInput id={id} value={org.name} onChange={(e) => setOrg((o) => ({ ...o, name: e.target.value }))} maxLength={120} />}</Field>
          <Field label="聯絡電話" hint="家屬頁面的「打電話給機構」會撥這個號碼">{(id) => <TextInput id={id} inputMode="tel" value={org.phone} onChange={(e) => setOrg((o) => ({ ...o, phone: e.target.value }))} maxLength={30} />}</Field>
        </div>
        <Button className="mt-3" busy={saveOrg.isPending} onClick={() => saveOrg.mutate()}>儲存</Button>
      </section>
      <section>
        <h2 className="text-lg text-ink-900">帳號</h2>
        <Loaded query={users}>
          {(u) => (
            <ul className="mt-3 divide-y divide-ink-100 border-y border-ink-100">
              {u.users.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1"><p className="font-[650] text-ink-900">{a.name}<span className="ml-2 text-sm font-[500] text-ink-500">{ROLE[a.role]}</span></p><p className="text-sm text-ink-600">{a.email}</p></div>
                  {!a.active ? <Tag tone="unclear">已停用</Tag> : null}
                  {a.active && a.mustChangePassword ? <Tag tone="unclear">還沒設定自己的密碼</Tag> : null}
                  {a.id !== me?.id ? (
                    <>
                      {a.active ? <Button tone="ghost" onClick={() => setResetting(a)}>重設密碼</Button> : null}
                      <Button tone="ghost" onClick={() => patch.mutate({ id: a.id, active: !a.active })}>{a.active ? '停用' : '恢復'}</Button>
                    </>
                  ) : <span className="text-sm text-ink-500">您自己</span>}
                </li>
              ))}
            </ul>
          )}
        </Loaded>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="姓名">{(id) => <TextInput id={id} value={form.displayName} onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))} maxLength={80} />}</Field>
          <Field label="電子郵件">{(id) => <TextInput id={id} type="email" autoComplete="off" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />}</Field>
          <Field label="角色">{(id) => <Select id={id} value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}><option value="staff">現場人員</option><option value="therapist">治療師</option><option value="admin">機構主管</option></Select>}</Field>
          <Field label="初始密碼" hint="至少 10 個字元，請當面交給對方。對方第一次登入時要換成自己的密碼">{(id) => <TextInput id={id} type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />}</Field>
        </div>
        <Button tone="primary" className="mt-3" disabled={!form.email || !form.displayName || form.password.length < 10} busy={create.isPending} onClick={() => create.mutate()}>建立帳號</Button>
      </section>
      <Dialog
        open={resetting !== null}
        onClose={closeReset}
        title={oneTime ? '一次性密碼' : `重設 ${resetting?.name ?? ''} 的密碼`}
        footer={oneTime ? <Button tone="primary" onClick={closeReset}>我已經交給對方</Button> : (
          <>
            <Button tone="ghost" onClick={closeReset}>取消</Button>
            <Button tone="primary" busy={reset.isPending} onClick={() => resetting && reset.mutate(resetting.id)}>重設密碼</Button>
          </>
        )}
      >
        {oneTime ? (
          <>
            <p className="text-sm leading-relaxed text-ink-700">請當面或用電話交給 {resetting?.name}。這組密碼只顯示這一次，只能用來登入後設定自己的密碼。</p>
            <p className="tabular mt-4 select-all rounded-md border border-ink-200 bg-ink-50 px-4 py-3 text-center text-2xl font-[700] tracking-wider text-ink-900" data-one-time>{oneTime}</p>
          </>
        ) : (
          <p className="text-sm leading-relaxed text-ink-700">{resetting?.name} 目前的密碼會立刻失效，已經登入的裝置也會被登出。系統會產生一組一次性密碼，由您交給對方。</p>
        )}
      </Dialog>
    </div>
  )
}
