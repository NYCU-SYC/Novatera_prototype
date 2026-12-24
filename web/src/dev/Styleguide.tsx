/**
 * DEVELOPMENT ROUTE. The design system on one page: colour, type and the
 * shared controls in every state, for review and for the screenshots in
 * docs/DESIGN_SYSTEM.md.
 */
import { useState } from 'react'
import { Wordmark } from '@/app/Wordmark'
import { Button, Dialog, Field, Notice, PageTitle, Segmented, Select, StatePanel, Switch, Tag, TextInput, ToastHost, Unvalidated } from '@/design/kit'
import { useToast } from '@/design/toast'

const COLOURS: [string, string, string][] = [
  ['ink-800', '#0F2E36', '主要文字、主要按鈕'], ['ink-600', '#355C66', '次要文字'], ['ink-100', '#E6EEF0', '分隔線、底色'],
  ['leaf-600', '#1E7F4F', '做對了、已完成'], ['leaf-100', '#DCF2E3', '選取中'], ['paper', '#FBFAF7', '頁面底色'],
  ['persimmon-500', '#D9730D', '需要調整（只用於此）'], ['vermilion-600', '#C8321F', '停止（只用於此）'], ['fog-500', '#8A9499', '看不清楚、離線'],
]

function Toasts() {
  const toast = useToast()
  return (
    <div className="flex gap-2">
      <Button onClick={() => toast.done('已儲存')}>成功訊息</Button>
      <Button onClick={() => toast.fail(new Error('沒有存成功：請檢查網路後再試一次。'))}>失敗訊息</Button>
    </div>
  )
}

export default function Styleguide() {
  const [seg, setSeg] = useState('b')
  const [on, setOn] = useState(true)
  const [open, setOpen] = useState(false)
  return (
    <ToastHost>
      <main className="mx-auto max-w-5xl px-8 py-10">
        <Wordmark className="text-ink-800" />
        <div className="mt-6"><PageTitle title="Design System" sub="人員 App、治療師後台與家屬端共用。訓練站另有一套以螢幕高度為單位的系統。" /></div>

        <h2 className="mt-10 text-lg">色彩</h2>
        <p className="mt-1 text-sm text-ink-600">顏色從不單獨傳達狀態：每個狀態同時有文字，多數還有圖示。</p>
        <ul className="mt-4 grid grid-cols-3 gap-4">
          {COLOURS.map(([name, hex, use]) => (
            <li key={name} className="flex items-center gap-3"><span className="size-12 shrink-0 rounded-md border border-ink-100" style={{ background: hex }} /><span className="text-sm"><b className="block text-ink-900">{name} <span className="tabular font-[500] text-ink-500">{hex}</span></b><span className="text-ink-600">{use}</span></span></li>
          ))}
        </ul>

        <h2 className="mt-10 text-lg">字級</h2>
        <div className="mt-3 grid gap-2">
          <p className="text-4xl font-[700]">今天做了運動 4xl</p>
          <p className="text-2xl font-[650]">需要您看的個案 2xl</p>
          <p className="text-lg font-[650]">坐姿雙手側舉 lg</p>
          <p className="text-base">內文 17px：每句一個重點，行長不超過 40 個中文字。 base</p>
          <p className="text-sm text-ink-600">輔助說明 15px sm</p>
          <p className="tabular text-2xl font-[700]">0123456789 等寬數字，Atkinson Hyperlegible Next</p>
        </div>

        <h2 className="mt-10 text-lg">按鈕</h2>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button tone="primary">主要動作</Button><Button>一般</Button><Button tone="ghost">次要</Button><Button tone="danger">我去處理</Button><Button busy>處理中</Button><Button disabled>不可用</Button><Button tone="primary" size="lg">開始</Button>
        </div>

        <h2 className="mt-10 text-lg">表單</h2>
        <div className="mt-3 grid max-w-2xl gap-4 sm:grid-cols-2">
          <Field label="稱呼" hint="訓練站會這樣叫他">{(id) => <TextInput id={id} defaultValue="王伯伯" />}</Field>
          <Field label="每組次數" error="次數要在 1 到 30 下之間">{(id) => <TextInput id={id} defaultValue="45" />}</Field>
          <Field label="角色">{(id) => <Select id={id}><option>現場人員</option><option>治療師</option></Select>}</Field>
          <div className="flex items-end gap-4"><Segmented label="示例" value={seg} onChange={setSeg} options={[{ value: 'a', label: '少' }, { value: 'b', label: '標準' }, { value: 'c', label: '多' }]} /><Switch label="示例開關" checked={on} onChange={setOn} /></div>
        </div>

        <h2 className="mt-10 text-lg">狀態標籤與提示</h2>
        <div className="mt-3 flex flex-wrap gap-2"><Tag>還沒做</Tag><Tag tone="good">已完成</Tag><Tag tone="adjust">需再確認</Tag><Tag tone="stop">尚未結案</Tag><Tag tone="unclear">離線</Tag><Tag tone="info">長者會用到</Tag><Unvalidated /></div>
        <div className="mt-4 grid gap-3">
          <Notice title="一般說明">資料只在訓練站上即時分析。</Notice>
          <Notice tone="good" title="已簽核">之後更動臨床參數會讓簽核失效。</Notice>
          <Notice tone="adjust" title="現在不能開始">同意書還沒有完成，請聯絡治療師。</Notice>
          <Notice tone="stop" title="2 件紅色事件尚未結案" />
        </div>

        <h2 className="mt-10 text-lg">五種非正常狀態</h2>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          <div className="rounded-lg border border-ink-100"><StatePanel kind="empty" title="還沒有個案" detail="先建立第一位個案，再為他建立訓練計畫。" action={<Button tone="primary">建立第一位個案</Button>} /></div>
          <div className="rounded-lg border border-ink-100"><StatePanel kind="offline" title="現在連不上伺服器" detail="已經在進行的訓練不受影響。" action={<Button>再試一次</Button>} /></div>
          <div className="rounded-lg border border-ink-100"><StatePanel kind="error" title="沒有載入成功" detail="系統發生問題，請稍後再試。" action={<Button>再試一次</Button>} /></div>
          <div className="rounded-lg border border-ink-100"><StatePanel kind="forbidden" title="您的帳號看不到這一頁" detail="臨床紀錄由治療師處理。" /></div>
        </div>

        <h2 className="mt-10 text-lg">對話框與訊息</h2>
        <div className="mt-3 flex gap-3"><Button onClick={() => setOpen(true)}>開啟對話框</Button><Toasts /></div>
        <Dialog open={open} onClose={() => setOpen(false)} title="王伯伯今天已經做過了" footer={<><Button onClick={() => setOpen(false)}>不用，取消</Button><Button tone="primary" onClick={() => setOpen(false)}>再做一次</Button></>}>
          <p>確定要再啟動一次訓練嗎？</p>
        </Dialog>
      </main>
    </ToastHost>
  )
}
