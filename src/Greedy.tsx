import { useEffect, useState } from "react";
const foods = ["🍎","🍇","🍉","🍓","🥕","🌽","🍔","🍕"];
type Round = { pick: string; result: string; reward: number };
type Save = { day: string; balance: number; history: Round[] };
const day = () => new Date().toISOString().slice(0,10);
function load(key: string): Save {
  try {
    const s = JSON.parse(localStorage.getItem(key) || "null") as Save | null;
    if (s && Number.isSafeInteger(s.balance) && s.balance >= 0 && Array.isArray(s.history)) {
      return s.day === day() ? s : { ...s, day: day(), balance: s.balance + 20000000 };
    }
  } catch {}
  return {day: day(), balance: 20000000, history: []};
}
export default function Greedy({name, close}: {name: string; close: () => void}) {
  const key = "greedy-practice:" + name;
  const [save,setSave] = useState(() => load(key));
  const [pick,setPick] = useState("");
  const [busy,setBusy] = useState(false);
  const [last,setLast] = useState<Round | null>(null);
  useEffect(() => { try { localStorage.setItem(key,JSON.stringify(save)); } catch {} },[key,save]);
  useEffect(() => {
    if (!busy) return;
    const timer = window.setTimeout(() => {
      const result = foods[crypto.getRandomValues(new Uint32Array(1))[0] % foods.length];
      const round = {pick,result,reward: pick === result ? 100000 : 0};
      setLast(round);
      setSave(s => ({day: day(),balance:s.balance + (s.day === day() ? 0 : 20000000) + round.reward,history:[round,...s.history].slice(0,12)}));
      setBusy(false);
    },1000);
    return () => window.clearTimeout(timer);
  },[busy,pick]);
  return <section dir="rtl" className="mx-auto max-w-lg space-y-4 rounded-3xl bg-white p-5 text-center">
    <header className="flex items-center justify-between"><h1 className="text-2xl font-bold">غريدي لمة</h1><button className="btn" onClick={close}>رجوع</button></header>
    <div className="rounded-2xl bg-sun p-4 text-xl font-bold">🪙 {save.balance.toLocaleString("ar")}</div>
    <p>اختر صنفًا</p>
    <div className="grid grid-cols-4 gap-3">{foods.map(f => <button key={f} disabled={busy} aria-pressed={pick===f} onClick={()=>setPick(f)} className={"rounded-2xl border-2 p-3 text-3xl "+(pick===f?"bg-sun border-grape":"bg-sky border-transparent")}>{f}</button>)}</div>
    <button className="btn w-full" disabled={!pick || busy} onClick={()=>setBusy(true)}>{busy?"جاري الجولة…":"ابدأ الجولة المجانية"}</button>
    <div aria-live="polite" className="rounded-2xl bg-sky p-4"><h2>نتيجة الجولة</h2>{busy?<span className="inline-block animate-spin text-4xl">🍉</span>:last?<><p className="text-4xl">{last.result}</p><p>{last.reward?"أحسنت! +100,000 نقطة":"حاول مرة أخرى"}</p></>:"—"}</div>
    <h2 className="font-bold">آخر النتائج</h2><div className="flex flex-wrap justify-center gap-2">{save.history.map((r,i)=><span key={i} className="rounded-xl bg-sky p-2">{r.result} {r.reward?"✓":"–"}</span>)}</div>
    <p className="text-sm">20 مليون نقطة مجانية يومياً. لا شراء ولا سحب ولا تحويل للمحفظة. الجولات مجانية. الرصيد تجريبي محفوظ على هذا الجهاز.</p>
  </section>;
}
