import { ArrowRight, HeartHandshake, House, MonitorPlay, Stethoscope, Tablet } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Wordmark } from './Wordmark'

const DOORS = [
  { to: '/station', icon: MonitorPlay, title: '訓練站', who: '接在電視或平板上，長者做運動用的畫面', note: '需要鏡頭與配對碼' },
  { to: '/staff', icon: Tablet, title: '現場人員', who: '啟動訓練、照看多站、處理通知', note: '平板或手機' },
  { to: '/console', icon: Stethoscope, title: '治療師後台', who: '個案、訓練計畫、報告與成效', note: '電腦瀏覽器' },
  { to: '/family', icon: HeartHandshake, title: '家屬', who: '看家人今天有沒有做、長期的變化', note: '需要機構給的開通碼' },
]

export default function Landing() {
  return (
    <main className="min-h-dvh bg-paper">
      <div className="mx-auto max-w-3xl px-6 py-14 sm:py-20">
        <Wordmark className="text-ink-800" />
        <h1 className="mt-10 text-3xl text-ink-900 sm:text-4xl">AI 智慧復健系統</h1>
        <p className="mt-3 max-w-xl text-base text-ink-600">請選擇這台裝置要用來做什麼。</p>
        <Link to="/home" className="group mt-8 flex items-center gap-5 rounded-lg border-2 border-leaf-700 bg-leaf-50 px-5 py-5 hover:bg-leaf-100">
          <House className="size-8 shrink-0 text-leaf-700" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-2xl font-[700] text-ink-900">在家運動</span>
            <span className="mt-0.5 block text-base text-ink-700">自己在家坐著做，鏡頭幫您數次數、提醒姿勢。不用帳號。</span>
          </span>
          <ArrowRight className="size-6 shrink-0 text-leaf-700 transition-transform group-hover:translate-x-1" aria-hidden />
        </Link>
        <h2 className="mt-10 text-base font-[650] text-ink-600">機構使用</h2>
        <ul className="mt-2 divide-y divide-ink-100 border-y border-ink-100">
          {DOORS.map((d) => (
            <li key={d.to}>
              <Link to={d.to} className="group flex items-center gap-5 py-5 pr-2 hover:bg-mist sm:px-3">
                <d.icon className="size-7 shrink-0 text-leaf-700" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-xl font-[650] text-ink-900">{d.title}</span>
                  <span className="mt-0.5 block text-sm text-ink-600">{d.who}</span>
                </span>
                <span className="hidden text-xs text-ink-500 sm:block">{d.note}</span>
                <ArrowRight className="size-5 shrink-0 text-ink-400 transition-transform group-hover:translate-x-1" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-10 text-xs leading-relaxed text-ink-500">本系統是訓練輔助工具，不是醫療器材，不做診斷，也不取代治療師的判斷。鏡頭畫面只在訓練站上即時分析，不會被儲存或傳送。</p>
      </div>
    </main>
  )
}
