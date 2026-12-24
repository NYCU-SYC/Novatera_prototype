import { ArrowLeft, ArrowRight, Footprints, Hand, History as HistoryIcon, Play, RotateCw, Settings as SettingsIcon, ShieldCheck, Sun, Timer } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { Wordmark } from '@/app/Wordmark'
import { HOME_PLANS } from './engine/plans'
import type { HomePlan } from './engine/types'
import { DemoFlow, PlanFlow } from './Flow'
import { forgetEverything, patchProfile, useHistory, useProfile } from './profileStore'
import { coachReadiness, type CoachStatus } from './coach'
import { doneToday, streak, weekStamps } from './store'
import './home.css'

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']
const AREA_ICON = { arms: Hand, trunk: RotateCw, legs: Footprints, all: Sun } as const

/** The home version: one person, at home, on their own device. Nothing here needs an account or a server to open. */
export default function HomeApp() {
  const profile = useProfile()
  useEffect(() => {
    const before = document.title
    document.title = 'NOVATERA 在家運動'
    return () => {
      document.title = before
    }
  }, [])
  return (
    <div className="hm" data-text={profile.textSize} data-contrast={profile.highContrast ? 'high' : 'normal'} lang="zh-Hant">
      <Routes>
        <Route index element={profile.onboardedAt ? <Today /> : <Navigate to="welcome" replace />} />
        <Route path="welcome" element={<Welcome />} />
        <Route path="go/:planId" element={profile.onboardedAt ? <PlanFlow /> : <Navigate to="/home/welcome" replace />} />
        <Route path="demo" element={<DemoFlow />} />
        <Route path="history" element={<Records />} />
        <Route path="settings" element={<Settings />} />
        <Route path="about" element={<About />} />
        <Route path="*" element={<Navigate to="/home" replace />} />
      </Routes>
    </div>
  )
}

function greeting(hour: number): string {
  return hour < 11 ? '早安' : hour < 18 ? '午安' : '晚安'
}

// ------------------------------------------------------------------ today

function Today() {
  const profile = useProfile()
  const history = useHistory()
  const navigate = useNavigate()
  const [now] = useState(() => Date.now())
  const [planId, setPlanId] = useState<string>(() => history[history.length - 1]?.planId ?? HOME_PLANS[0]!.id)
  const plan: HomePlan = HOME_PLANS.find((p) => p.id === planId) ?? HOME_PLANS[0]!
  const d = new Date(now)
  const done = doneToday(history, now)
  const run = streak(history, now)
  const week = weekStamps(history, now)
  return (
    <main className="hm-page">
      <header className="hm-top" style={{ justifyContent: 'space-between' }}>
        <Wordmark compact className="text-ink-800" />
        <Link to="/home/settings" className="hm-back" style={{ marginRight: '-0.7em', marginLeft: 0 }} aria-label="設定"><SettingsIcon aria-hidden /></Link>
      </header>
      <h1 style={{ fontSize: '1.7em', fontWeight: 800, lineHeight: 1.25 }}>{profile.name ? `${profile.name}，${greeting(d.getHours())}` : greeting(d.getHours())}</h1>

      <section className="hm-cal" data-sealed={done} data-rest={d.getDay() === 0 || d.getDay() === 6} aria-label={`今天是 ${d.getMonth() + 1} 月 ${d.getDate()} 日星期${WEEKDAYS[d.getDay()]}${done ? '，今天已經做過運動' : ''}`}>
        <div className="hm-cal-head" aria-hidden>
          <span>{d.getFullYear()} 年 {d.getMonth() + 1} 月</span>
          <span>星期{WEEKDAYS[d.getDay()]}</span>
        </div>
        <div className="hm-cal-body" aria-hidden>
          <span className="hm-cal-day">{d.getDate()}</span>
          <div className="hm-cal-side">
            <p className="hm-cal-week">{done ? '今天做過了' : '今天還沒做'}</p>
            <p className="hm-cal-good">宜：<b>{plan.name}</b></p>
            <p className="hm-cal-good">{run >= 2 ? `已經連續 ${run} 天` : run === 1 ? '昨天有做，今天再來' : '想做的時候就做，不用勉強'}</p>
          </div>
        </div>
        {done ? <span className="hm-seal" aria-hidden>今日<br />完成</span> : null}
      </section>

      <ul className="hm-week" aria-label="這個星期">
        {week.map((x) => {
          const wd = WEEKDAYS[new Date(x.date).getDay()]
          return (
            <li key={x.date} data-stamped={x.stamped} data-today={x.today} aria-label={`星期${wd}${x.stamped ? '，有做' : x.future ? '' : '，沒有做'}${x.today ? '，今天' : ''}`}>
              <i aria-hidden>{x.stamped ? '印' : ''}</i>
              <span aria-hidden>{wd}</span>
            </li>
          )
        })}
      </ul>

      <h2 className="hm-h" id="hm-plans">今天想做哪一種</h2>
      <div className="hm-plans" role="radiogroup" aria-labelledby="hm-plans">
        {HOME_PLANS.map((p) => {
          const Icon = AREA_ICON[p.area]
          return (
              <button key={p.id} type="button" role="radio" aria-checked={p.id === plan.id} className="hm-plan" onClick={() => setPlanId(p.id)}>
                <span className="hm-plan-pic" aria-hidden><Icon /></span>
                <span>
                  <span className="hm-plan-name">{p.name}</span>
                  <span className="hm-plan-what">{p.blurb}</span>
                </span>
                <span className="hm-plan-min">約 {p.minutes} 分鐘</span>
              </button>
          )
        })}
      </div>

      {/* Stays at the bottom edge of the screen while the list above scrolls, so "start" never has to be looked for. */}
      <div className="hm-startbar">
        <button type="button" className="hm-btn hm-btn--big hm-btn--wide" onClick={() => navigate(`/home/go/${plan.id}`)}>
          <Play aria-hidden />開始{plan.name}
        </button>
      </div>

      <nav className="hm-row" style={{ marginTop: '1em' }} aria-label="其他">
        <Link to="/home/demo" className="hm-btn hm-btn--quiet"><Timer aria-hidden />一分鐘體驗</Link>
        <Link to="/home/history" className="hm-btn hm-btn--quiet"><HistoryIcon aria-hidden />我的紀錄</Link>
      </nav>
      <p className="hm-fine">
        這是居家運動的輔助工具，不能取代醫師或治療師。<Link to="/home/about" className="hm-link" style={{ minHeight: 0, display: 'inline' }}>安全與隱私說明</Link>
      </p>
    </main>
  )
}

// ------------------------------------------------------------------ first use

function Welcome() {
  const profile = useProfile()
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const [name, setName] = useState(profile.name)
  const finish = () => {
    patchProfile({ name: name.trim().slice(0, 12), onboardedAt: Date.now() })
    navigate('/home', { replace: true })
  }
  return (
    <main className="hm-page" style={{ minHeight: '100dvh', display: 'grid', alignContent: 'center', gap: '1em' }}>
      <Wordmark className="text-ink-800" />
      {step === 0 ? (
        <>
          <h1 style={{ fontSize: '2em', fontWeight: 800, lineHeight: 1.25 }}>在家坐著，跟著做運動</h1>
          <p className="hm-lead">鏡頭會看您的動作，幫您數次數，姿勢跑掉的時候提醒您。每次幾分鐘，想做的時候再做。</p>
          <div>
            <label className="hm-label" htmlFor="hm-name">要怎麼稱呼您？<span className="hm-note" style={{ fontWeight: 500 }}>（可以不填）</span></label>
            <input id="hm-name" className="hm-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={12} placeholder="例如：阿嬤、王伯伯" autoComplete="off" />
          </div>
          <button type="button" className="hm-btn hm-btn--big hm-btn--wide" onClick={() => setStep(1)}>下一步<ArrowRight aria-hidden /></button>
          <Link to="/home/demo" className="hm-link" style={{ justifySelf: 'center' }}>先看一分鐘體驗</Link>
        </>
      ) : step === 1 ? (
        <>
          <h1 style={{ fontSize: '2em', fontWeight: 800, lineHeight: 1.25 }}>需要準備三樣東西</h1>
          <ol className="hm-steps">
            <li>一張穩固、有靠背、沒有輪子的椅子</li>
            <li>把這台裝置放在桌上，鏡頭看得到您的肩膀和兩隻手</li>
            <li>兩邊留出手伸直的空間，地上不要有東西</li>
          </ol>
          <p className="hm-note">第一次用的時候，瀏覽器會問要不要讓這個網頁使用鏡頭，請按「允許」。</p>
          <div className="hm-row">
            <button type="button" className="hm-btn hm-btn--quiet" onClick={() => setStep(0)}><ArrowLeft aria-hidden />上一步</button>
            <button type="button" className="hm-btn" onClick={() => setStep(2)}>下一步<ArrowRight aria-hidden /></button>
          </div>
        </>
      ) : (
        <>
          <h1 style={{ fontSize: '2em', fontWeight: 800, lineHeight: 1.25 }}>開始之前，請先知道</h1>
          <SafetyPoints />
          <div className="hm-row">
            <button type="button" className="hm-btn hm-btn--quiet" onClick={() => setStep(1)}><ArrowLeft aria-hidden />上一步</button>
            <button type="button" className="hm-btn" onClick={finish}><ShieldCheck aria-hidden />我知道了</button>
          </div>
        </>
      )}
    </main>
  )
}

function SafetyPoints() {
  return (
    <ul className="hm-list">
      <li><b>這是輔助工具，不是醫療</b><small>它不做診斷，也不能取代醫師或治療師。醫師或治療師有交代的事，請照他們說的做。</small></li>
      <li><b>不舒服就停</b><small>運動中如果疼痛、頭暈、胸悶或喘不過氣，請立刻按「不舒服，先停」。沒有好轉請聯絡家人或醫療人員，緊急請打 119。</small></li>
      <li><b>鏡頭畫面不會離開這台裝置</b><small>畫面只在這裡即時分析，不會被存下來，也不會上傳。紀錄只存在這台裝置上，可以在設定裡清除。</small></li>
      <li><b>鏡頭和 AI 都可能看錯</b><small>次數和提醒是估計出來的。覺得不對的時候，以自己的感覺為準。</small></li>
    </ul>
  )
}

// ------------------------------------------------------------------ records

function Records() {
  const history = useHistory()
  const navigate = useNavigate()
  const list = [...history].reverse()
  return (
    <main className="hm-page">
      <header className="hm-top">
        <button type="button" className="hm-back" onClick={() => navigate('/home')} aria-label="回首頁"><ArrowLeft aria-hidden /></button>
        <h1>我的紀錄</h1>
      </header>
      {list.length === 0 ? (
        <>
          <p className="hm-lead">還沒有紀錄。做完第一次運動，這裡就會出現。</p>
          <Link to="/home" className="hm-btn hm-btn--wide" style={{ marginTop: '1em' }}>去選今天的運動</Link>
        </>
      ) : (
        <>
          <p className="hm-lead">一共做了 {list.length} 次。紀錄只存在這台裝置上。</p>
          <ul className="hm-list" style={{ marginTop: '0.8em' }}>
            {list.map((r) => {
              const d = new Date(r.startedAt)
              return (
                <li key={r.id}>
                  <b>{d.getMonth() + 1} 月 {d.getDate()} 日 星期{WEEKDAYS[d.getDay()]}</b>
                  <span>{r.planName}</span>
                  <small>
                    {r.totals.reps > 0 ? `${r.totals.reps} 下，${r.totals.reached} 下到位` : r.totals.led > 0 ? `跟著做 ${r.totals.led} 下` : '有開始'}
                    ｜{Math.max(1, Math.round(r.durationMs / 60_000))} 分鐘
                    {r.endReason === 'discomfort' ? '｜因為不舒服停下來' : r.endReason !== 'completed' ? '｜提早結束' : ''}
                    {r.feeling ? `｜做完覺得${r.feeling === 'easy' ? '很輕鬆' : r.feeling === 'ok' ? '剛剛好' : '有點累'}` : ''}
                  </small>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </main>
  )
}

// ------------------------------------------------------------------ settings

function Choice<T extends string | boolean>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <li>
      <span className="hm-set-name" id={`hm-set-${label}`}>{label}</span>
      <div className="hm-choice" role="radiogroup" aria-labelledby={`hm-set-${label}`}>
        {options.map((o) => (
          <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
        ))}
      </div>
    </li>
  )
}

function Settings() {
  const profile = useProfile()
  const navigate = useNavigate()
  const [sure, setSure] = useState(false)
  return (
    <main className="hm-page">
      <header className="hm-top">
        <button type="button" className="hm-back" onClick={() => navigate('/home')} aria-label="回首頁"><ArrowLeft aria-hidden /></button>
        <h1>設定</h1>
      </header>
      <ul className="hm-set">
        <li>
          <label className="hm-set-name" htmlFor="hm-set-name">稱呼</label>
          <input id="hm-set-name" className="hm-input" value={profile.name} maxLength={12} onChange={(e) => patchProfile({ name: e.target.value })} placeholder="例如：阿嬤、王伯伯" autoComplete="off" />
        </li>
        <Choice label="字的大小" value={profile.textSize} options={[{ value: 'standard', label: '標準' }, { value: 'large', label: '加大' }]} onChange={(textSize) => patchProfile({ textSize })} />
        <Choice label="畫面對比" value={profile.highContrast} options={[{ value: false, label: '一般' }, { value: true, label: '高對比' }]} onChange={(highContrast) => patchProfile({ highContrast })} />
        <Choice label="語音" value={profile.voice} options={[{ value: true, label: '開' }, { value: false, label: '關（只看字幕）' }]} onChange={(voice) => patchProfile({ voice })} />
        <Choice label="說話速度" value={profile.speechRate} options={[{ value: 'slow', label: '慢一點' }, { value: 'normal', label: '一般' }]} onChange={(speechRate) => patchProfile({ speechRate })} />
        <Choice label="提醒多寡" value={profile.cues} options={[{ value: 'few', label: '少一點' }, { value: 'standard', label: '一般' }, { value: 'many', label: '多一點' }]} onChange={(cues) => patchProfile({ cues })} />
        <Choice label="動作幅度" value={profile.gentle} options={[{ value: false, label: '標準' }, { value: true, label: '小一點' }]} onChange={(gentle) => patchProfile({ gentle })} />
        <Choice label="自己的畫面" value={profile.mirror} options={[{ value: true, label: '像照鏡子' }, { value: false, label: '不左右相反' }]} onChange={(mirror) => patchProfile({ mirror })} />
        <li>
          <span className="hm-set-name">這台裝置上的紀錄</span>
          <p className="hm-note">稱呼、設定和每次運動的紀錄都只存在這台裝置上。清除之後無法復原。</p>
          {sure ? (
            <div className="hm-row">
              <button type="button" className="hm-btn hm-btn--stop" onClick={() => { forgetEverything(); navigate('/home', { replace: true }) }}>確定清除</button>
              <button type="button" className="hm-btn hm-btn--quiet" onClick={() => setSure(false)}>不要清除</button>
            </div>
          ) : (
            <button type="button" className="hm-btn hm-btn--quiet" onClick={() => setSure(true)}>清除全部紀錄</button>
          )}
        </li>
      </ul>
      <CoachCheck />
      <Link to="/home/about" className="hm-link" style={{ marginTop: '0.6em' }}><ShieldCheck aria-hidden />安全與隱私說明</Link>
    </main>
  )
}

/**
 * For whoever sets the machine up: is the AI coach's model there, and can it answer in time? Asked only when the
 * button is pressed, because asking loads the model into memory. No picture is sent; it is one short text question.
 */
function CoachCheck() {
  const [status, setStatus] = useState<CoachStatus | 'asking' | null>(null)
  const check = () => {
    setStatus('asking')
    void coachReadiness().then(setStatus)
  }
  return (
    <section className="hm-check" aria-labelledby="hm-check">
      <h2 className="hm-h" id="hm-check">小葉教練（AI）</h2>
      <p className="hm-note">AI 教練用的是這台電腦上的模型，畫面不會傳到外面。沒有它，動作一樣由骨架規則判斷，提醒用固定句子。</p>
      <button type="button" className="hm-btn hm-btn--quiet" onClick={check} disabled={status === 'asking'}>{status === 'asking' ? '正在問模型，請稍等' : '檢查 AI 教練能不能用'}</button>
      <div aria-live="polite">
        {status && status !== 'asking' ? (
          status.state === 'ready' ? (
            <p className="hm-check-out" data-ok="true"><b>可以使用。</b>回答的模型：{status.model}。{status.note ? `${status.note}。` : ''}</p>
          ) : (
            <p className="hm-check-out" data-ok="false"><b>現在不能使用。</b>{status.reason}。{status.fix ? `（給安裝的人：${status.fix}）` : ''}</p>
          )
        ) : null}
      </div>
    </section>
  )
}

function About() {
  const navigate = useNavigate()
  return (
    <main className="hm-page">
      <header className="hm-top">
        <button type="button" className="hm-back" onClick={() => navigate(-1)} aria-label="回上一頁"><ArrowLeft aria-hidden /></button>
        <h1>安全與隱私說明</h1>
      </header>
      <SafetyPoints />
      <h2 className="hm-h">它怎麼看您的動作</h2>
      <ul className="hm-list">
        <li><b>骨架規則：每一個畫面都在看</b><small>從鏡頭畫面找出肩膀、手肘、手腕這些位置，算出動作做到哪裡、有沒有聳肩或歪身體。次數、到位與否和立即的提醒都由它決定。</small></li>
        <li><b>小葉教練（AI）：隔幾秒看一眼</b><small>這台電腦上如果裝了視覺語言模型，它會在開始前、動作中和休息時各看一眼畫面，用一句話說得更貼近當下。它說的每一句都先經過用字核對，而且只有在骨架規則也看到同一件事的時候才會說出口。沒有裝的時候，提醒是固定的句子。</small></li>
        <li><b>看不清楚的時候</b><small>會告訴您怎麼調整位置；一直看不清楚，可以改成「跟著做」，這時不判斷動作，也不算進成果。</small></li>
      </ul>
      <p className="hm-fine">這裡的動作、次數與提醒門檻是產品的預設值，還沒有經過職能治療師逐項確認，也沒有以真實長者的使用驗證過。</p>
    </main>
  )
}
