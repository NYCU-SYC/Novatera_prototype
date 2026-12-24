import { Home, RotateCcw } from 'lucide-react'
import { useEffect } from 'react'
import { requireExercise } from '@/core/exercises'
import { cuePhrase } from '@/core/feedback'
import { renderPhrase } from '@/core/speech/phrases'
import type { HomeResult } from './engine/types'

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

/** Today's calendar page with the red seal coming down on it: the moment of finishing. */
export function Celebrate({ result, onDone, autoMs }: { result: HomeResult; onDone: () => void; autoMs: number }) {
  const d = new Date(result.startedAt)
  useEffect(() => {
    const id = setTimeout(onDone, autoMs)
    return () => clearTimeout(id)
  }, [onDone, autoMs])
  return (
    <main className="hm-center">
      <div style={{ width: 'min(100%, 26em)', display: 'grid', gap: '1em' }}>
        <h1 className="hm-big" aria-live="polite">做完了，辛苦了</h1>
        <div className="hm-cal" data-sealed data-rest={d.getDay() === 0 || d.getDay() === 6}>
          <div className="hm-cal-head">
            <span>{d.getFullYear()} 年 {d.getMonth() + 1} 月</span>
            <span>星期{WEEKDAYS[d.getDay()]}</span>
          </div>
          <div className="hm-cal-body">
            <span className="hm-cal-day">{d.getDate()}</span>
            <div className="hm-cal-side">
              <p className="hm-cal-week">{result.planName}</p>
              <p className="hm-cal-good">{result.summary.headline}</p>
            </div>
          </div>
          <span className="hm-seal" data-fresh>今日<br />完成</span>
        </div>
        <button type="button" className="hm-btn hm-btn--big hm-btn--wide" onClick={onDone}>看今天的成果</button>
      </div>
    </main>
  )
}

function Measure({ name, n, of, what }: { name: string; n: number; of: number; what: string }) {
  return (
    <li className="hm-measure">
      <span className="hm-measure-name">{name}</span>
      <span className="hm-measure-n">{n} <small>／{of} 下</small></span>
      <div className="hm-track" role="img" aria-label={`${of} 下裡有 ${n} 下`}>
        <b style={{ transform: `scaleX(${of ? n / of : 0})` }} />
      </div>
      <span className="hm-measure-what">{what}</span>
    </li>
  )
}

/**
 * What was done, in counts a person can check against what they remember doing.
 * No score: a single number would claim more than a camera can know.
 */
export function Report({ result, summary, onHome, onAgain, againLabel }: { result: HomeResult; summary: HomeResult['summary']; onHome: () => void; onAgain?: () => void; againLabel?: string }) {
  const t = result.totals
  const seconds = Math.round(result.durationMs / 1000)
  const length = result.demo ? `${seconds} 秒` : `${Math.max(1, Math.round(result.durationMs / 60_000))} 分鐘`
  const title = result.endReason === 'completed' ? '今天的成果' : result.endReason === 'discomfort' ? '今天先到這裡' : '今天做到這裡'
  return (
    <main className="hm-page">
      <header className="hm-top">
        <h1>{title}</h1>
      </header>
      {result.simulated ? <p className="hm-sim">這一次用的是模擬人形，不是真人，也不是即時辨識。下面的數字只用來展示畫面，不會存進紀錄。</p> : null}
      <section className="hm-result" data-sealed={result.endReason === 'completed'} aria-label="這一次的結果">
        <p className="hm-result-n" aria-label={`${t.reps + t.led} 下`}>{t.reps + t.led}<small> 下</small></p>
        <div className="hm-result-what">
          <p className="hm-headline">{t.reps > 0 || t.led > 0 ? (summary.source === 'model' ? result.summary.headline : summary.headline) : '今天有開始，就很好。'}</p>
          <p className="hm-note">{result.planName}｜{length}</p>
        </div>
        {result.endReason === 'completed' ? <span className="hm-seal" aria-hidden>今日<br />完成</span> : null}
      </section>

      {t.reps > 0 ? (
        <ul className="hm-measures">
          <Measure name="到位" n={t.reached} of={t.reps} what="動作做到這個動作設定的幅度" />
          <Measure name="姿勢穩" n={t.steady} of={t.reps} what="沒有聳肩、歪身體這些借力的動作" />
          <Measure name="節奏剛好" n={t.paced} of={t.reps} what="不急，慢慢做完一下" />
        </ul>
      ) : null}
      {result.noPicture ? (
        <p className="hm-note" style={{ marginTop: '0.8em' }}>這一次沒有用鏡頭，是看著示範跟著做的。畫面看不到您，所以上面是帶著您數的下數，沒有判斷動作做得怎麼樣。</p>
      ) : result.followAlong ? (
        <p className="hm-note" style={{ marginTop: '0.8em' }}>這一次有一段是「跟著做」：鏡頭看不清楚，所以沒有判斷動作，也沒有算進上面的數字。跟著做了 {t.led} 下。</p>
      ) : null}

      {summary.tip || summary.source === 'model' ? (
        <div className="hm-quote">
          <p>{summary.source === 'model' ? summary.headline : summary.tip}</p>
          {summary.source === 'model' && summary.tip ? <p style={{ marginTop: '0.4em' }}>{summary.tip}</p> : null}
          <small>{summary.source === 'model' ? '小葉教練（AI）看了今天的紀錄後寫的一句話，用語經過檢查。數字以上面的紀錄為準。' : '小葉教練的固定提醒，依今天最常出現的情況挑選。'}</small>
        </div>
      ) : null}

      {result.exercises.length > 1 || result.exercises.some((e) => e.topCue) ? (
        <>
          <h2 className="hm-h">每個動作</h2>
          <ul className="hm-list">
            {result.exercises.map((e) => {
              const key = e.topCue ? cuePhrase(e.topCue, requireExercise(e.id).metric) : null
              return (
                <li key={e.id}>
                  <b>{e.name}</b>
                  <span>{e.reps > 0 ? `${e.reps} 下，${e.reached} 下到位` : e.led > 0 ? `跟著做 ${e.led} 下` : '這次沒有做'}</span>
                  {key ? <small>可以留意：{renderPhrase(key, { length: 'standard', addressAs: '' })}</small> : null}
                </li>
              )
            })}
          </ul>
        </>
      ) : null}

      {result.coach.length > 0 ? (
        <>
          <h2 className="hm-h">小葉教練說過的話</h2>
          <ul className="hm-list">
            {result.coach.map((c, i) => (
              <li key={i}>
                <b>{c.text}</b>
                <span>{clock(c.atMs)}</span>
                <small>{c.source === 'vlm' ? 'AI 看了畫面後寫的，說出口前經過用字核對，而且骨架規則也看到同一件事' : '固定句子'}｜{c.kind === 'setup' ? '開始前看環境' : c.kind === 'review' ? '休息時回顧上一組' : '動作中的提醒'}</small>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <div className="hm-row" style={{ marginTop: '1.4em' }}>
        {onAgain ? (
          <button type="button" className="hm-btn" onClick={onAgain}>
            <RotateCcw aria-hidden />{againLabel ?? '再做一次'}
          </button>
        ) : null}
        <button type="button" className={onAgain ? 'hm-btn hm-btn--quiet' : 'hm-btn'} onClick={onHome}>
          <Home aria-hidden />回首頁
        </button>
      </div>
      <p className="hm-fine" style={{ marginTop: '1.2em' }}>
        {result.simulated
          ? '這些數字來自模擬人形的預設動作，不是鏡頭量到的，也不是醫療評估。'
          : `${result.noPicture ? '這些數字是依時間帶著數的' : '這些數字是鏡頭估計出來的，可能有誤差'}，只給您自己參考，不是醫療評估。運動後如果疼痛、頭暈或胸悶沒有好轉，請聯絡家人或醫療人員。`}
      </p>
    </main>
  )
}

function clock(ms: number): string {
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
