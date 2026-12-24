/**
 * 管-04 患者資料管理. The list on the left, one person's file on the right.
 * The one line for floor staff and the therapist's own precautions are kept
 * apart, in the data and on the page.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { Archive, ClipboardPen, Copy, LineChart, Lock, Plus, Search, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useSession } from '@/app/session'
import { ApiError, api, request } from '@/data/api'
import { dayLabel } from '@/data/format'
import type { ClientFile } from '@/data/types'
import { Avatar, Button, Dialog, Field, Loaded, Notice, PageTitle, Segmented, StatePanel, Switch, Tag, TextArea, TextInput } from '@/design/kit'
import { useToast } from '@/design/toast'

interface ListData {
  clients: ClientFile[]
  lifeGoals: string[]
  demoMode: boolean
}
type Tab = 'basic' | 'consent' | 'goal' | 'family'
const TABS: { value: Tab; label: string }[] = [
  { value: 'basic', label: '基本資料' },
  { value: 'consent', label: '同意' },
  { value: 'goal', label: '生活目標' },
  { value: 'family', label: '家屬' },
]
const SHARE: { key: string; label: string; what: string }[] = [
  { key: 'attendance', label: '出席', what: '今天有沒有做、這星期做了幾次' },
  { key: 'progress', label: '長期變化', what: '用身體地標表示的前後對照，不含角度' },
  { key: 'events', label: '事件通知', what: '經治療師確認後才發送的通知' },
  { key: 'advice', label: '照護建議', what: '治療師寫給家屬的在家注意事項' },
]

export default function Clients() {
  const { id } = useParams()
  const navigate = useNavigate()
  const role = useSession((s) => s.me?.role)
  const [search, setSearch] = useState('')
  const [archived, setArchived] = useState(false)
  const [creating, setCreating] = useState(false)
  const list = useQuery({ queryKey: ['clients', search, archived], queryFn: () => api.get<ListData>(`/clients?archived=${archived}${search ? `&q=${encodeURIComponent(search)}` : ''}`) })

  return (
    <>
      <PageTitle
        title="個案"
        actions={
          <Button tone="primary" icon={<Plus className="size-4" aria-hidden />} onClick={() => setCreating(true)} disabled={list.data?.demoMode} title={list.data?.demoMode ? '示範模式下不能建立真實個案' : undefined}>
            新增個案
          </Button>
        }
      />
      {list.data?.demoMode ? (
        <div className="mt-4">
          <Notice tone="adjust">示範模式下只有示範個案，不能建立真實個案。請先到「機構設定」完成臨床參數簽核。</Notice>
        </div>
      ) : null}
      <div className="mt-6 grid gap-8 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-400" aria-hidden />
            <TextInput aria-label="搜尋姓名" placeholder="搜尋姓名" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <label className="mt-2 flex min-h-9 items-center gap-2 text-sm text-ink-600">
            <input type="checkbox" className="size-4 accent-leaf-700" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
            顯示已封存
          </label>
          <Loaded query={list}>
            {(d) =>
              d.clients.length === 0 ? (
                <p className="mt-6 text-sm text-ink-500">{search ? '沒有符合的個案。' : archived ? '沒有已封存的個案。' : '還沒有個案。'}</p>
              ) : (
                <ul className="mt-2 divide-y divide-ink-100 border-y border-ink-100">
                  {d.clients.map((c) => (
                    <li key={c.id}>
                      <Link to={`/console/clients/${c.id}`} aria-current={c.id === id ? 'page' : undefined} className={clsx('flex min-h-14 items-center gap-3 px-2', c.id === id ? 'bg-leaf-50' : 'hover:bg-ink-50')}>
                        <Avatar name={c.addressAs} size={36} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-[650] text-ink-900">{c.fullName}</span>
                          <span className="block truncate text-xs text-ink-500">{c.addressAs}</span>
                        </span>
                        {!c.consented ? <Tag tone="adjust">未同意</Tag> : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              )
            }
          </Loaded>
        </div>
        <div className="min-w-0">{id ? <FileView key={id} id={id} lifeGoals={list.data?.lifeGoals ?? []} therapist={role === 'therapist'} /> : <StatePanel kind="empty" title="選一位個案" detail="從左邊的名單點選，或新增一位個案。" />}</div>
      </div>
      {creating ? <CreateDialog onClose={() => setCreating(false)} onCreated={(c) => { setCreating(false); navigate(`/console/clients/${c.id}`) }} /> : null}
    </>
  )
}

function Line({ label, children, locked }: { label: string; children: ReactNode; locked?: boolean }) {
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-center gap-4 border-b border-ink-100 py-3">
      <p className="flex items-center gap-1.5 text-sm font-[650] text-ink-600">
        {label}
        {locked ? <Lock className="size-3.5 text-ink-400" aria-label="僅治療師" /> : null}
      </p>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

/** A text value that saves when the field is left, so the file never has a half-typed state on the server. */
function Editable({ value, onSave, label, placeholder, multiline, maxLength = 120, disabled }: { value: string | null | undefined; onSave: (v: string) => void; label: string; placeholder?: string; multiline?: boolean; maxLength?: number; disabled?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const shared = {
    'aria-label': label,
    placeholder,
    maxLength,
    disabled,
    value: draft ?? value ?? '',
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: () => {
      if (draft !== null && draft.trim() !== (value ?? '')) onSave(draft.trim())
      setDraft(null)
    },
  }
  return multiline ? <TextArea rows={3} {...shared} /> : <TextInput {...shared} />
}

function FileView({ id, lifeGoals, therapist }: { id: string; lifeGoals: string[]; therapist: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [tab, setTab] = useState<Tab>('basic')
  const q = useQuery({ queryKey: ['client', id], queryFn: () => api.get<ClientFile>(`/clients/${id}`) })
  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.patch<ClientFile>(`/clients/${id}`, patch),
    onSuccess: (data) => {
      qc.setQueryData(['client', id], (old: ClientFile | undefined) => ({ ...old, ...data }))
      void qc.invalidateQueries({ queryKey: ['clients'] })
    },
    onError: (e) => toast.fail(e),
  })

  return (
    <Loaded query={q}>
      {(c) => (
        <article>
          <header className="flex flex-wrap items-center gap-4">
            <Avatar name={c.addressAs} size={56} />
            <div className="min-w-0 flex-1">
              <h2 className="text-2xl text-ink-900">{c.fullName}</h2>
              <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-ink-600">
                稱呼「{c.addressAs}」{c.demo ? <Tag tone="adjust">示範個案</Tag> : null}
                {!c.active ? <Tag tone="unclear">已封存</Tag> : null}
                {!c.consented ? <Tag tone="adjust">同意書未完成：不能啟動訓練</Tag> : null}
              </p>
            </div>
            {therapist ? (
              <>
                <Link to={`/console/clients/${id}/trends`}>
                  <Button icon={<LineChart className="size-4" aria-hidden />}>成效分析</Button>
                </Link>
                <Link to={`/console/clients/${id}/plan`}>
                  <Button tone="primary" icon={<ClipboardPen className="size-4" aria-hidden />}>
                    {c.plan ? '調整訓練計畫' : '建立訓練計畫'}
                  </Button>
                </Link>
              </>
            ) : null}
          </header>

          <div role="tablist" aria-label="個案檔案" className="mt-6 flex gap-1 border-b border-ink-100">
            {TABS.map((t) => (
              <button key={t.value} role="tab" type="button" aria-selected={tab === t.value} onClick={() => setTab(t.value)} className={clsx('relative min-h-11 px-4 text-sm font-[650]', tab === t.value ? 'text-ink-900 after:absolute after:inset-x-2 after:-bottom-px after:h-[3px] after:rounded-full after:bg-leaf-600' : 'text-ink-500 hover:text-ink-800')}>
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'basic' ? (
            <div role="tabpanel" className="mt-2">
              <Line label="姓名">
                <Editable label="姓名" value={c.fullName} onSave={(v) => v && save.mutate({ fullName: v })} maxLength={80} />
              </Line>
              <Line label="稱呼">
                <Editable label="稱呼" value={c.addressAs} onSave={(v) => v && save.mutate({ addressAs: v })} maxLength={12} />
              </Line>
              <Line label="大頭照">
                <label className="inline-flex min-h-11 cursor-pointer items-center gap-3 text-sm text-ink-700">
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="max-w-xs text-sm file:mr-3 file:min-h-10 file:rounded-md file:border file:border-ink-200 file:bg-white file:px-3 file:font-[600] file:text-ink-800"
                    aria-label="上傳大頭照"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (!file) return
                      const form = new FormData()
                      form.append('file', file)
                      request(`/clients/${id}/photo`, { method: 'POST', raw: form })
                        .then(() => {
                          toast.done('大頭照已更新')
                          void qc.invalidateQueries({ queryKey: ['client', id] })
                        })
                        .catch((err) => toast.fail(err))
                    }}
                  />
                  <span className="text-ink-500">{c.hasPhoto ? '已有照片。報到時會顯示，幫長者確認是不是本人。' : '還沒有照片。報到時會只顯示稱呼。小於 2 MB。'}</span>
                </label>
              </Line>
              <Line label="座位／編號">
                <Editable label="座位或編號" value={c.seat} onSave={(v) => save.mutate({ seat: v || null })} maxLength={20} />
              </Line>
              {therapist ? (
                <>
                  <Line label="患側" locked>
                    <Segmented label="患側" value={c.affectedSide ?? 'none'} options={[{ value: 'none', label: '無' }, { value: 'left', label: '左' }, { value: 'right', label: '右' }]} onChange={(v) => save.mutate({ affectedSide: v })} />
                  </Line>
                  <Line label="輔具" locked>
                    <Editable label="輔具" value={c.aids} placeholder="例如：四腳拐" onSave={(v) => save.mutate({ aids: v || null })} />
                  </Line>
                  <Line label="站立許可" locked>
                    <div className="flex items-center gap-3">
                      <Switch label="站立許可" checked={!!c.standingPermit} onChange={(v) => save.mutate({ standingPermit: v })} />
                      <span className="text-sm text-ink-600">{c.standingPermit ? '已許可站姿動作' : '未許可，僅坐姿'}</span>
                    </div>
                  </Line>
                  <Line label="聽力與視力" locked>
                    <Editable label="聽力與視力備註" value={c.sensoryNote} placeholder="例如：右耳較差" onSave={(v) => save.mutate({ sensoryNote: v || null })} />
                  </Line>
                  <Line label="舉手確認的高度" locked>
                    <Segmented label="舉手確認的高度" value={c.raiseLevel ?? 'shoulder'} options={[{ value: 'shoulder', label: '過肩' }, { value: 'chest', label: '到胸口即可' }]} onChange={(v) => save.mutate({ raiseLevel: v })} />
                  </Line>
                  <Line label="指令長度" locked>
                    <Segmented label="指令長度" value={c.sentenceLength ?? 'standard'} options={[{ value: 'standard', label: '標準' }, { value: 'short', label: '短句（認知較弱）' }]} onChange={(v) => save.mutate({ sentenceLength: v })} />
                  </Line>
                  <Line label="等待回應" locked>
                    <Segmented label="等待回應的秒數" value={String(c.promptWaitMs ?? 6000)} options={[{ value: '6000', label: '6 秒' }, { value: '8000', label: '8 秒' }, { value: '10000', label: '10 秒' }]} onChange={(v) => save.mutate({ promptWaitMs: Number(v) })} />
                  </Line>
                  <Line label="給現場人員的一句話" locked>
                    <Editable label="給現場人員的一句話" value={c.staffNote} placeholder="例如：右肩不要舉過頭" onSave={(v) => save.mutate({ staffNote: v || null })} />
                    <p className="mt-1 text-xs text-ink-500">人員 App 只會顯示這一句，看不到下面的注意事項。</p>
                  </Line>
                  <Line label="禁忌與注意事項" locked>
                    <Editable label="禁忌與注意事項" multiline maxLength={1000} value={c.precautions} placeholder="僅治療師可見" onSave={(v) => save.mutate({ precautions: v || null })} />
                  </Line>
                  <Notes id={id} />
                </>
              ) : (
                <div className="mt-4">
                  <Notice>患側、站立許可、注意事項等專業紀錄由治療師維護，主管帳號不顯示。</Notice>
                </div>
              )}
              <div className="mt-6 flex items-center gap-3">
                <Button tone="ghost" icon={<Archive className="size-4" aria-hidden />} onClick={() => save.mutate({ active: !c.active })}>
                  {c.active ? '封存這位個案' : '取消封存'}
                </Button>
                <p className="text-xs text-ink-500">個案不會被刪除，只會封存；紀錄完整保留。</p>
              </div>
            </div>
          ) : null}
          {tab === 'consent' ? <ConsentTab c={c} id={id} /> : null}
          {tab === 'goal' ? (
            <div role="tabpanel" className="mt-4 max-w-xl">
              {therapist ? (
                <>
                  <p className="text-sm text-ink-600">訓練站會在說明今天的內容與結束時提到它，例如「這些動作，幫助您自己拿櫃子上的碗」。</p>
                  <div className="mt-4 grid gap-2">
                    {lifeGoals.map((g) => (
                      <label key={g} className={clsx('flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3', c.lifeGoal === g ? 'border-leaf-600 bg-leaf-50' : 'border-ink-200')}>
                        <input type="radio" name="goal" className="size-4 accent-leaf-700" checked={c.lifeGoal === g} onChange={() => save.mutate({ lifeGoal: g })} />
                        {g}
                      </label>
                    ))}
                  </div>
                  <Field label="或自己寫" hint="12 個字以內，以「自己…」開頭最清楚" className="mt-4">
                    {() => <Editable label="自訂生活目標" value={lifeGoals.includes(c.lifeGoal ?? '') ? '' : c.lifeGoal} maxLength={20} onSave={(v) => save.mutate({ lifeGoal: v || null })} />}
                  </Field>
                  <Field label="每週目標次數" className="mt-4">
                    {() => <Segmented label="每週目標次數" value={String(c.weeklyGoal ?? 3)} options={[2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n} 次` }))} onChange={(v) => save.mutate({ weeklyGoal: Number(v) })} />}
                  </Field>
                </>
              ) : (
                <Notice>生活目標由治療師與長者一起訂定。</Notice>
              )}
            </div>
          ) : null}
          {tab === 'family' ? <FamilyTab c={c} id={id} therapist={therapist} /> : null}
        </article>
      )}
    </Loaded>
  )
}

function Notes({ id }: { id: string }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [text, setText] = useState('')
  const q = useQuery({ queryKey: ['notes', id], queryFn: () => api.get<{ notes: { id: string; body: string; author: string; createdAt: string }[] }>(`/clients/${id}/notes`) })
  const add = useMutation({
    mutationFn: () => api.post(`/clients/${id}/notes`, { body: text }),
    onSuccess: () => {
      setText('')
      void qc.invalidateQueries({ queryKey: ['notes', id] })
    },
    onError: (e) => toast.fail(e),
  })
  return (
    <section className="mt-6" aria-labelledby="notes-title">
      <h3 id="notes-title" className="flex items-center gap-1.5 text-sm font-[650] text-ink-600">
        治療師註記 <Lock className="size-3.5 text-ink-400" aria-label="僅治療師" />
      </h3>
      <div className="mt-2 flex gap-2">
        <TextInput aria-label="新增註記" placeholder="例如：右肩痛，目標改為肩高以下" value={text} onChange={(e) => setText(e.target.value)} maxLength={300} />
        <Button onClick={() => add.mutate()} disabled={!text.trim()} busy={add.isPending}>
          加入
        </Button>
      </div>
      <ul className="mt-3 grid gap-2">
        {(q.data?.notes ?? []).map((n) => (
          <li key={n.id} className="text-sm leading-relaxed text-ink-800">
            <span className="tabular mr-2 text-ink-500">{dayLabel(n.createdAt)}</span>
            {n.body}
            <span className="ml-2 text-ink-500">{n.author}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function ConsentTab({ c, id }: { c: ClientFile; id: string }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [signer, setSigner] = useState(c.consentBy ?? '')
  const [share, setShare] = useState<Record<string, boolean>>(c.consentFamily ?? {})
  const save = useMutation({
    mutationFn: () => api.post<ClientFile>(`/clients/${id}/consent`, { signedBy: signer, family: share }),
    onSuccess: (data) => {
      qc.setQueryData(['client', id], (old: ClientFile | undefined) => ({ ...old, ...data }))
      void qc.invalidateQueries({ queryKey: ['clients'] })
      toast.done('已記錄同意內容')
    },
    onError: (e) => toast.fail(e),
  })
  return (
    <div role="tabpanel" className="mt-4 max-w-2xl">
      {c.consentAt ? <Notice tone="good" title={`已於 ${dayLabel(c.consentAt)} 記錄同意`}>簽署人：{c.consentBy}</Notice> : <Notice tone="adjust" title="同意書還沒有完成">完成之前，這位個案不能啟動訓練。</Notice>}
      <p className="mt-5 text-sm leading-relaxed text-ink-600">
        這一頁記錄的是紙本同意書已經說明並簽署。說明時請包含：鏡頭畫面只在訓練站上即時分析，不儲存也不傳送；系統會保存訓練的次數與幅度等紀錄，以及 90 天的骨架點位（不是影像）；長者可以隨時停止使用。
      </p>
      <Field label="簽署人" hint="本人，或法定代理人的姓名與關係" className="mt-5">
        {(fid) => <TextInput id={fid} value={signer} onChange={(e) => setSigner(e.target.value)} maxLength={80} />}
      </Field>
      <fieldset className="mt-5">
        <legend className="text-sm font-[650] text-ink-700">長者同意分享給家屬的內容</legend>
        <ul className="mt-2 divide-y divide-ink-100 border-y border-ink-100">
          {SHARE.map((s) => (
            <li key={s.key} className="flex items-center gap-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-[650] text-ink-900">{s.label}</p>
                <p className="text-sm text-ink-600">{s.what}</p>
              </div>
              <Switch label={`分享${s.label}`} checked={!!share[s.key]} onChange={(v) => setShare((x) => ({ ...x, [s.key]: v }))} />
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-ink-500">沒有勾選的項目，家屬端完全不會出現。之後關掉某一項，家屬端會立刻看不到。</p>
      </fieldset>
      <Button tone="primary" className="mt-5" disabled={!signer.trim()} busy={save.isPending} onClick={() => save.mutate()}>
        {c.consentAt ? '更新同意內容' : '記錄同意'}
      </Button>
    </div>
  )
}

interface FamilyData {
  links: { id: string; contactName: string; relation: string | null; activatedAt: string | null; revoked: boolean; devices: number; codePending: boolean }[]
  notices: { id: string; kind: 'weekly' | 'event' | 'advice'; title: string; body: Record<string, unknown>; status: 'draft' | 'confirmed'; createdAt: string; confirmedAt: string | null; readAt: string | null }[]
  consentFamily: Record<string, boolean>
}

function FamilyTab({ c, id, therapist }: { c: ClientFile; id: string; therapist: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: ['family', id], queryFn: () => api.get<FamilyData>(`/clients/${id}/family`) })
  const [name, setName] = useState('')
  const [relation, setRelation] = useState('')
  const [code, setCode] = useState<{ code: string; who: string } | null>(null)
  const [advice, setAdvice] = useState(['', '', ''])
  const [event, setEvent] = useState({ what: '', did: '', you: '' })
  const refresh = () => void qc.invalidateQueries({ queryKey: ['family', id] })
  const add = useMutation({
    mutationFn: () => api.post<{ code: string }>(`/clients/${id}/family`, { contactName: name, relation: relation || null }),
    onSuccess: (out) => {
      setCode({ code: out.code, who: name })
      setName('')
      setRelation('')
      refresh()
    },
    onError: (e) => toast.fail(e),
  })
  const reissue = useMutation({ mutationFn: (l: { id: string; who: string }) => api.post<{ code: string }>(`/family-links/${l.id}/code`).then((o) => ({ ...o, who: l.who })), onSuccess: (o) => { setCode({ code: o.code, who: o.who }); refresh() }, onError: (e) => toast.fail(e) })
  const revoke = useMutation({ mutationFn: (linkId: string) => api.del(`/family-links/${linkId}`), onSuccess: refresh, onError: (e) => toast.fail(e) })
  const draft = useMutation({
    mutationFn: (body: { kind: string; body: Record<string, unknown> }) => api.post(`/clients/${id}/family-notices`, body),
    onSuccess: () => {
      setAdvice(['', '', ''])
      setEvent({ what: '', did: '', you: '' })
      refresh()
      toast.done('已存為草稿。確認後家屬才看得到。')
    },
    onError: (e) => toast.fail(e),
  })
  const confirm = useMutation({ mutationFn: (nid: string) => api.post(`/family-notices/${nid}/confirm`), onSuccess: refresh, onError: (e) => toast.fail(e) })
  const remove = useMutation({ mutationFn: (nid: string) => api.del(`/family-notices/${nid}`), onSuccess: refresh, onError: (e) => toast.fail(e) })
  const anyShare = Object.values(c.consentFamily ?? {}).some(Boolean)

  return (
    <div role="tabpanel" className="mt-4 grid max-w-3xl gap-8">
      {!anyShare ? <Notice tone="adjust" title="長者還沒有同意分享任何內容">請先到「同意」分頁勾選，才能替家屬開通。</Notice> : null}
      <Loaded query={q}>
        {(d) => (
          <>
            <section aria-labelledby="fam-links">
              <h3 id="fam-links" className="text-lg text-ink-900">家屬連結</h3>
              <p className="mt-1 text-sm text-ink-600">每位家屬一組一次性的開通碼，請當面交給家屬。開通後這台裝置會記住 30 天。</p>
              {d.links.length ? (
                <ul className="mt-3 divide-y divide-ink-100 border-y border-ink-100">
                  {d.links.map((l) => (
                    <li key={l.id} className="flex flex-wrap items-center gap-3 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-[650] text-ink-900">
                          {l.contactName}
                          {l.relation ? <span className="ml-2 text-sm font-[500] text-ink-500">{l.relation}</span> : null}
                        </p>
                        <p className="text-sm text-ink-600">{l.revoked ? '已停用' : l.activatedAt ? `已開通｜${l.devices} 台裝置` : l.codePending ? '開通碼已發出，尚未使用' : '開通碼已過期'}</p>
                      </div>
                      {!l.revoked ? (
                        <>
                          <Button onClick={() => reissue.mutate({ id: l.id, who: l.contactName })}>重發開通碼</Button>
                          <Button tone="ghost" onClick={() => revoke.mutate(l.id)}>停用</Button>
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <Field label="家屬姓名" className="w-44">{(fid) => <TextInput id={fid} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />}</Field>
                <Field label="關係" className="w-32">{(fid) => <TextInput id={fid} value={relation} onChange={(e) => setRelation(e.target.value)} maxLength={30} placeholder="例如：女兒" />}</Field>
                <Button tone="primary" disabled={!name.trim() || !anyShare} busy={add.isPending} onClick={() => add.mutate()}>新增並產生開通碼</Button>
              </div>
            </section>

            {therapist ? (
              <section aria-labelledby="fam-advice">
                <h3 id="fam-advice" className="text-lg text-ink-900">在家可以做的事</h3>
                <p className="mt-1 text-sm text-ink-600">由您親自寫，最多三條，每條一個具體、在家做得到的動作。系統不會代寫。</p>
                <div className="mt-3 grid gap-2">
                  {advice.map((a, i) => (
                    <TextInput key={i} aria-label={`建議 ${i + 1}`} placeholder={['拿高處的東西時，先用左手扶穩', '每天飯後坐著做雙手前舉 10 下', '（可不填）'][i]} maxLength={40} value={a} onChange={(e) => setAdvice((x) => x.map((v, j) => (j === i ? e.target.value : v)))} />
                  ))}
                </div>
                <Button className="mt-3" disabled={!advice.some((a) => a.trim()) || !c.consentFamily?.advice} busy={draft.isPending} onClick={() => draft.mutate({ kind: 'advice', body: { items: advice } })}>存為草稿</Button>
              </section>
            ) : null}

            <section aria-labelledby="fam-event">
              <h3 id="fam-event" className="text-lg text-ink-900">事件通知</h3>
              <p className="mt-1 text-sm text-ink-600">固定三段，只寫事實，不寫推測與診斷。系統不會自動通知家屬；每一則都要經治療師或主管確認。</p>
              <div className="mt-3 grid gap-3">
                <Field label="發生了什麼">{(fid) => <TextArea id={fid} rows={2} maxLength={120} value={event.what} onChange={(e) => setEvent((x) => ({ ...x, what: e.target.value }))} placeholder="做第 3 個動作時說右肩會痛，系統立刻停止這個動作" />}</Field>
                <Field label="我們做了什麼">{(fid) => <TextArea id={fid} rows={2} maxLength={120} value={event.did} onChange={(e) => setEvent((x) => ({ ...x, did: e.target.value }))} placeholder="工作人員到場，換動作後完成訓練" />}</Field>
                <Field label="您可以做什麼">{(fid) => <TextArea id={fid} rows={2} maxLength={120} value={event.you} onChange={(e) => setEvent((x) => ({ ...x, you: e.target.value }))} placeholder="回家後留意右肩，持續疼痛請就醫" />}</Field>
              </div>
              <Button className="mt-3" disabled={!event.what.trim() || !event.did.trim() || !event.you.trim() || !c.consentFamily?.events} busy={draft.isPending} onClick={() => draft.mutate({ kind: 'event', body: event })}>存為草稿</Button>
            </section>

            {d.notices.length ? (
              <section aria-labelledby="fam-sent">
                <h3 id="fam-sent" className="text-lg text-ink-900">草稿與已發送</h3>
                <ul className="mt-3 divide-y divide-ink-100 border-y border-ink-100">
                  {d.notices.map((n) => (
                    <li key={n.id} className="flex flex-wrap items-start gap-3 py-3">
                      <div className="min-w-0 flex-1 text-sm">
                        <p className="flex flex-wrap items-center gap-2">
                          <Tag tone={n.status === 'confirmed' ? 'good' : 'neutral'}>{n.status === 'confirmed' ? '已發送' : '草稿：家屬看不到'}</Tag>
                          <span className="font-[650] text-ink-900">{n.kind === 'advice' ? '照護建議' : n.kind === 'event' ? '事件通知' : '每週摘要'}</span>
                          <span className="text-ink-500">{dayLabel(n.createdAt)}</span>
                          {n.status === 'confirmed' ? <span className="text-ink-500">{n.readAt ? '家屬已讀' : '家屬尚未讀'}</span> : null}
                        </p>
                        <p className="mt-1 leading-relaxed text-ink-700">{n.kind === 'advice' ? (n.body.items as string[]).join('；') : n.kind === 'event' ? `${String(n.body.what)}／${String(n.body.did)}／${String(n.body.you)}` : String(n.body.text)}</p>
                      </div>
                      {n.status === 'draft' ? <Button tone="primary" onClick={() => confirm.mutate(n.id)}>確認並發送</Button> : null}
                      <button type="button" aria-label="刪除" onClick={() => remove.mutate(n.id)} className="grid size-11 place-items-center rounded-md text-ink-500 hover:bg-ink-100">
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </Loaded>

      <Dialog open={!!code} onClose={() => setCode(null)} title={`給${code?.who ?? ''}的開通碼`} footer={<Button tone="primary" onClick={() => setCode(null)}>我抄好了</Button>}>
        <p className="text-sm text-ink-600">這組碼只顯示這一次，7 天內有效，使用一次後失效。請當面交給家屬，並請他開啟家屬頁面輸入。</p>
        <p className="tabular mt-5 select-all rounded-md bg-mist py-5 text-center text-4xl font-[700] tracking-[0.3em] text-ink-900">{code?.code}</p>
        <div className="mt-4 flex justify-center">
          <Button icon={<Copy className="size-4" aria-hidden />} onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}/family  開通碼：${code?.code ?? ''}`).then(() => toast.done('已複製網址與開通碼'))}>複製網址與開通碼</Button>
        </div>
      </Dialog>
    </div>
  )
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (c: ClientFile) => void }) {
  const [fullName, setFullName] = useState('')
  const [addressAs, setAddressAs] = useState('')
  const [birthYear, setBirthYear] = useState('')
  const [similar, setSimilar] = useState<{ id: string; fullName: string; birthYear: number | null; active: boolean }[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const create = useMutation({
    mutationFn: (force: boolean) => api.post<ClientFile>('/clients', { fullName, addressAs, birthYear: birthYear ? Number(birthYear) : null, force }),
    onSuccess: onCreated,
    onError: (e) => {
      if (e instanceof ApiError && e.detail?.code === 'possibleDuplicate') setSimilar(e.detail.similar as typeof similar)
      else setError(e instanceof Error ? e.message : '沒有成功')
    },
  })
  return (
    <Dialog
      open
      onClose={onClose}
      title="新增個案"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          {similar ? (
            <Button tone="primary" busy={create.isPending} onClick={() => create.mutate(true)}>不是同一位，仍要建立</Button>
          ) : (
            <Button tone="primary" busy={create.isPending} disabled={!fullName.trim() || !addressAs.trim()} onClick={() => create.mutate(false)}>建立</Button>
          )}
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="姓名">{(fid) => <TextInput id={fid} value={fullName} onChange={(e) => { setFullName(e.target.value); setSimilar(null) }} maxLength={80} />}</Field>
        <Field label="稱呼" hint="訓練站會這樣叫他，例如：王伯伯">{(fid) => <TextInput id={fid} value={addressAs} onChange={(e) => setAddressAs(e.target.value)} maxLength={12} />}</Field>
        <Field label="出生年（西元，可不填）">{(fid) => <TextInput id={fid} inputMode="numeric" value={birthYear} onChange={(e) => setBirthYear(e.target.value.replace(/\D/g, '').slice(0, 4))} />}</Field>
        {similar ? (
          <Notice tone="adjust" title="已經有同名的個案，請確認是不是同一位">
            <ul className="mt-1">
              {similar.map((s) => (
                <li key={s.id}>
                  <Link className="font-[650] underline" to={`/console/clients/${s.id}`} onClick={onClose}>{s.fullName}</Link>
                  {s.birthYear ? `｜${s.birthYear} 年生` : ''}{s.active ? '' : '｜已封存'}
                </li>
              ))}
            </ul>
          </Notice>
        ) : null}
        {error ? <Notice tone="stop">{error}</Notice> : null}
        <p className="text-xs text-ink-500">建立後請到「同意」分頁記錄同意書，並建立訓練計畫；兩者都完成才能啟動訓練。</p>
      </div>
    </Dialog>
  )
}
