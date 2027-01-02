import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { io } from "socket.io-client";
import "./style.css";

type Msg = { id: string; name: string; text: string; at: number };
type Reply = { error?: string; name: string; token?: string; vipLevel?: number; history: Msg[] };
const socket = io();
const colors = ["bg-sun", "bg-mint", "bg-coral", "bg-white"];
const colorOf = (n: string) => colors[[...n].reduce((a, c) => a + c.charCodeAt(0), 0) % colors.length];

function App() {
  const [me, setMe] = useState("");
  const [mode, setMode] = useState<"guest" | "login" | "register">("guest");
  const [name, setName] = useState("");
  const [email,setEmail] = useState("");
  const [vip,setVip] = useState(0);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [online, setOnline] = useState<string[]>([]);
  const [panel,setPanel] = useState<"search"|"profile"|"groups"|"createGroup"|"wallet"|"games"|null>(null);
  const [answer,setAnswer]=useState("");
  const [wallet,setWallet] = useState<{coins?:string;diamonds?:string;gems?:string;error?:string;log?:{kind:string;amount:string;created_at:string}[]}>({});
  const [currency,setCurrency] = useState<"coins"|"diamonds"|"gems">("coins");
  const [amount,setAmount] = useState("");
  const [recipient,setRecipient] = useState("");
  const [gift,setGift] = useState("rose");
  const refreshWallet=()=>socket.timeout(10000).emit("wallet",(err:unknown,r:typeof wallet)=>setWallet(err?{error:"تعذر الاتصال"}:r));
  const [activeGroup,setActiveGroup]=useState<{id:string;name:string}|null>(null);
  const [groupMessages,setGroupMessages]=useState<(Msg & {groupId:string})[]>([]);
  const [groupQuery,setGroupQuery] = useState("");
  const [groupResults,setGroupResults] = useState<{id:string;name:string}[]>([]);
  const [query,setQuery] = useState("");
  const [results,setResults] = useState<string[]>([]);
  const [notice,setNotice] = useState("");
  const [profileEmail,setProfileEmail] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const creds = useRef<object | null>(null);

  const join = (data: object) => socket.emit("join", data, (r: Reply) => {
    if (r.error) { setError(r.error); setMe(""); creds.current = null; localStorage.removeItem("token"); return; }
    if (r.token) localStorage.setItem("token", r.token);
    creds.current = r.token ? { mode: "token", token: r.token } : { mode: "guest", name: r.name };
    setError(""); setMe(r.name); setVip(r.vipLevel || 0); setMsgs(r.history);
  });

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (token) creds.current = { mode: "token", token };
    const onConnect = () => { if (creds.current) join(creds.current); };
    socket.on("connect", onConnect);
    if (socket.connected) onConnect();
    socket.on("message", (m: Msg) => setMsgs((x) => [...x.slice(-99), m]));
    socket.on("online", setOnline);
    socket.on("groupMessage",(m:Msg & {groupId:string})=>setGroupMessages(x=>[...x.slice(-99),m]));
    socket.on("disconnect",()=>{setActiveGroup(null);setGroupMessages([]);});
    socket.on("historyCleared",()=>setMsgs([]));
    return () => { socket.off(); };
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs]);

  const enter = (e: FormEvent) => { e.preventDefault(); join({ mode, name: mode === "login" ? email : name, email, password }); };
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) { socket.emit(activeGroup?"groupMessage":"message", text); setText(""); }
  };

  if (!me) return (
    <main className="grid min-h-dvh place-items-center p-4">
      <form onSubmit={enter} className="pop w-full max-w-sm space-y-3 rounded-3xl border-4 border-ink bg-white p-6">
        <h1 className="text-4xl font-extrabold text-grape">لمة العرب</h1>
        <div className="flex gap-2">
          {([["guest", "ضيف"], ["login", "دخول"], ["register", "حساب جديد"]] as const).map(([k, label]) => (
            <button type="button" key={k} onClick={() => { setMode(k); setError(""); }}
              className={`flex-1 rounded-full py-1 ${mode === k ? "bg-sun font-semibold" : "bg-sky"}`}>{label}</button>
          ))}
        </div>
        {mode !== "login" && <input className="field" placeholder="الاسم المستعار" maxLength={20} value={name} onChange={(e) => setName(e.target.value)} />}
        {mode !== "guest" && <input className="field" type="email" required placeholder="البريد الإلكتروني" value={email} onChange={(e)=>setEmail(e.target.value)} />}
        {mode !== "guest" && <input className="field" type="password" placeholder="كلمة السر" value={password} onChange={(e) => setPassword(e.target.value)} />}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <button className="btn w-full">{mode === "register" ? "أنشئ الحساب" : "ادخل الدردشة"}</button>
      </form>
    </main>
  );

  return (
    <div className="mx-auto flex h-dvh max-w-5xl gap-3 p-3">
      <aside className="hidden w-52 overflow-y-auto rounded-3xl bg-grape p-4 text-white sm:block">
        <h2 className="mb-2 text-xl font-semibold">المتصلون {online.length}</h2>
        {online.map((n) => <p key={n} className="truncate">{n}</p>)}
      </aside>
      <main className="flex min-w-0 flex-1 flex-col rounded-3xl bg-white p-3">
        <header className="flex justify-between border-b-2 border-sky pb-2">
          <h1 className="text-2xl font-extrabold">{activeGroup?.name||"العامة"} {vip === 8 && <span className="text-sm">VIP8</span>}</h1>
          <button onClick={() => {
            const token = localStorage.getItem("token");
            if (token) socket.emit("logout", token);
            localStorage.removeItem("token");
            location.reload();
          }}>خروج</button>
        </header>
        <nav className="flex flex-wrap gap-2 py-2">
          <button className="btn" onClick={()=>{setPanel("games");setNotice("");}}>الألعاب</button>
          <button className="btn" onClick={()=>{setPanel("wallet");setNotice("");refreshWallet();}}>المحفظة</button>
          <button className="btn" onClick={()=>{setPanel("groups");setGroupQuery("");setGroupResults([]);setNotice("");}}>بحث الجروبات</button>
          <button className="btn" onClick={()=>{setPanel("createGroup");setGroupQuery("");setNotice("");}}>جروب جديد</button>
          <button className="btn" onClick={()=>{setPanel("search");setNotice("");setResults([]);}}>بحث المستخدمين</button>
          <button className="btn" onClick={()=>{setPanel("profile");setNotice("");setProfileEmail("");socket.timeout(10000).emit("profileSelf",(err:unknown,r:{email?:string;error?:string})=>{setProfileEmail(err?"":r.email||"");setNotice(err?"تعذر الاتصال":r.error||"");});}}>ملفي الشخصي</button>
        </nav>
        {panel && <section className="rounded-xl border p-3 space-y-2">
          <button type="button" onClick={()=>{setPanel(null);setNotice("");}}>إغلاق</button>
          {panel==="games" ? <div className="space-y-3">
            <h2>قائمة الألعاب</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <article className="rounded-2xl border-2 border-sun bg-white p-4">
                <div className="mb-2 text-4xl">🎡</div>
                <h3 className="text-xl font-bold">غريدي لمة</h3>
                <p>جولة عشوائية مع أصناف الطعام ومكافآت مجانية.</p>
                <a className="btn mt-3 inline-block" href="/gredy.html" target="_blank" rel="noreferrer">العب الآن</a>
              </article>
              <form className="rounded-2xl border-2 border-sky bg-white p-4 space-y-2" onSubmit={e=>{e.preventDefault();socket.timeout(10000).emit("quizReward",answer,(err:unknown,r:{error?:string})=>setNotice(err?"تعذر الاتصال":r.error||"ربحت 500 عملة ذهبية"));}}>
                <div className="text-4xl">🧮</div>
                <h3 className="text-xl font-bold">تحدي الحساب المجاني</h3>
                <p>كم يساوي 5 + 3؟</p>
                <input className="field" inputMode="numeric" value={answer} onChange={e=>setAnswer(e.target.value)} required/>
                <button className="btn">تحقق من الإجابة</button>
              </form>
            </div>
          </div> : panel==="wallet" ? <div className="space-y-3">
          <div className="flex flex-wrap gap-2">{([["coins","🪙 ذهب"],["diamonds","💎 ألماس"],["gems","جواهر"]] as const).map(([k,label])=><button key={k} className={currency===k?"btn":"field"} onClick={()=>setCurrency(k)}>{label}</button>)}</div>
          <div className="rounded-2xl bg-grape p-4 text-white"><p>الرصيد</p><strong className="break-all text-2xl">{wallet[currency]??"—"}</strong></div>
          {wallet.error && <p>{wallet.error}</p>}
          <button className="btn" onClick={()=>socket.timeout(10000).emit("dailyReward",(err:unknown,r:{error?:string})=>{setNotice(err?"تعذر الاتصال":r.error||"تم إضافة 1000 عملة");refreshWallet();})}>استلام المكافأة اليومية</button>
          {currency==="diamonds" && <form onSubmit={e=>{e.preventDefault();socket.timeout(10000).emit("convertDiamonds",amount,(err:unknown,r:{error?:string})=>{setNotice(err?"تعذر الاتصال":r.error||"تم التحويل");refreshWallet();});}}><p>كل 10 ألماسات = 3 عملات ذهبية (نسبة تجريبية)</p><input className="field" inputMode="numeric" pattern="[0-9]+" value={amount} onChange={e=>setAmount(e.target.value)} required/><button className="btn">تحويل</button></form>}
          {currency==="coins" && <form onSubmit={e=>{e.preventDefault();socket.timeout(10000).emit("sendGift",{target:recipient,gift},(err:unknown,r:{error?:string})=>{setNotice(err?"تعذر الاتصال":r.error||"تم إرسال الهدية");refreshWallet();});}}><input className="field" placeholder="اسم المستلم" value={recipient} onChange={e=>setRecipient(e.target.value)} required/><select className="field" value={gift} onChange={e=>setGift(e.target.value)}><option value="rose">وردة — 1000</option><option value="car">سيارة — 100000</option><option value="palace">قصر — 1000000</option></select><button className="btn">إرسال هدية</button></form>}
          <h3>سجل العمليات</h3><div className="max-h-32 overflow-y-auto">{wallet.log?.map((l,i)=><p key={i}>{({quiz_reward:"مكافأة التحدي",daily_reward:"مكافأة يومية",convert:"تحويل",gift_received:"هدية مستلمة",gift_sent:"هدية مرسلة"} as Record<string,string>)[l.kind]||l.kind}: {l.amount}</p>)}</div>
        </div> : panel==="groups" || panel==="createGroup" ? <><form className="flex gap-2" onSubmit={e=>{e.preventDefault();const creating=panel==="createGroup";setGroupResults([]);setNotice("جار التنفيذ");socket.timeout(10000).emit(creating?"createGroup":"searchGroups",groupQuery,(err:unknown,r:{group?:{id:string;name:string};groups?:{id:string;name:string}[];error?:string})=>{setGroupResults(err?[]:r.group?[r.group]:r.groups||[]);setNotice(err?"تعذر الاتصال":r.error||(r.group?"تم إنشاء الجروب":r.groups?.length?"":"لا توجد نتائج"));});}}><input className="field" placeholder="اسم الجروب" value={groupQuery} onChange={e=>setGroupQuery(e.target.value)} maxLength={60} required/><button className="btn">{panel==="createGroup"?"إنشاء":"بحث"}</button></form><div className="max-h-32 overflow-y-auto">{groupResults.map(g=><button className="btn" key={g.id} onClick={()=>socket.timeout(10000).emit("enterGroup",g.id,(err:unknown,r:{group?:{id:string;name:string};error?:string})=>{if(err||!r.group){setNotice(err?"تعذر الاتصال":r.error||"تعذر الدخول");return;}setActiveGroup(r.group);setGroupMessages([]);setPanel(null);})}>{g.name}</button>)}</div></> : panel==="search" ? <><form className="flex gap-2" onSubmit={e=>{e.preventDefault();setResults([]);setNotice("جار البحث");socket.timeout(10000).emit("searchUsers",query,(err:unknown,r:{users?:string[];error?:string})=>{setResults(err?[]:r.users||[]);setNotice(err?"تعذر الاتصال":r.error||(r.users?.length?"":"لا توجد نتائج"));});}}><input className="field" placeholder="اسم المستخدم" value={query} onChange={e=>setQuery(e.target.value)} maxLength={20} required/><button className="btn">بحث</button></form><div className="max-h-32 overflow-y-auto">{results.map(n=><p key={n}>{n}</p>)}</div></> : <><p>اسم المستخدم: {me}</p><p>البريد الإلكتروني: {profileEmail||"غير متاح"}</p></>}
          {notice && <p role="status">{notice}</p>}
        </section>}
        {activeGroup && <button className="btn" onClick={()=>{socket.emit("leaveGroup");setActiveGroup(null);setGroupMessages([]);}}>العودة للعامة</button>}
        {vip === 8 && <section className="rounded-xl border p-2 text-sm"><b>لوحة الإدارة VIP8</b><button type="button" className="btn" onClick={()=>socket.timeout(20000).emit("emailTest",(err:unknown,r:{message:string})=>alert(err?"انتهت مهلة الطلب":r.message))}>إرسال رمز اختبار البريد</button><button type="button" className="btn" onClick={()=>{const code=prompt("أدخل رمز البريد");if(code)socket.timeout(10000).emit("emailTestVerify",code,(err:unknown,r:{message:string})=>alert(err?"انتهت مهلة الطلب":r.message));}}>تأكيد الرمز</button><button className="btn" onClick={()=>{if(confirm("مسح رسائل العامة؟")) socket.emit("admin",{action:"clear"},(r:{ok:boolean})=>{if(!r.ok) alert("تعذر التنفيذ");});}}>مسح الرسائل</button><div className="max-h-32 overflow-y-auto">{online.filter(n=>n!==me).map(n=><div key={n} className="flex flex-wrap gap-2"><span>{n}</span>{[["mute","كتم"],["unmute","إلغاء الكتم"],["kick","طرد"]].map(([action,label])=><button key={action} onClick={()=>socket.emit("admin",{action,name:n},(r:{ok:boolean})=>alert(r.ok?"تم التنفيذ":"تعذر التنفيذ"))}>{label}</button>)}</div>)}</div></section>}
        <div className="flex-1 space-y-2 overflow-y-auto py-3">
          {(activeGroup?groupMessages.filter(m=>m.groupId===activeGroup.id):msgs).map((m) => (
            <div key={m.id} className={`pop w-fit max-w-[85%] break-words rounded-2xl border-2 border-ink/10 px-4 py-2 ${colorOf(m.name)} ${m.name === me ? "me-auto" : "ms-auto"}`}>
              <b className="block text-sm">{m.name}</b>{m.text}
            </div>
          ))}
          <div ref={end} />
        </div>
        <form onSubmit={send} className="flex gap-2">
          <input className="field" placeholder="اكتب رسالتك" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn">إرسال</button>
        </form>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
