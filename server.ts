import express from "express";
import { createServer } from "node:http";
import { randomUUID, randomInt, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Server } from "socket.io";
import bcrypt from "bcryptjs";
import pg from "pg";

type Message = { id: string; name: string; text: string; at: number };
type JoinInput = { mode?: "guest" | "login" | "register" | "token"; name?: string; email?: string; password?: string; token?: string };
type JoinReply = { error?: string; name: string; token?: string; vipLevel?: number; history: Message[] };

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);
const port = Number(process.env.PORT || 3000);
const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(here, "dist");

const GAME_BETTING_MS = 20000;
const GAME_RESULT_MS = 8000;
const GAME_CYCLE_MS = GAME_BETTING_MS + GAME_RESULT_MS;
let gameRound = {
  roundId: 0,
  phase: "betting" as "betting" | "result",
  bettingEndsAt: 0,
  resultEndsAt: 0,
  win: -1,
};
const gameBets = new Map<string, { index: number; amount: string }>();

function getGameState() {
  return {
    roundId: gameRound.roundId,
    phase: gameRound.phase,
    bettingEndsAt: gameRound.bettingEndsAt,
    resultEndsAt: gameRound.resultEndsAt,
    win: gameRound.phase === "result" ? gameRound.win : null,
  };
}

function syncGame() {
  const now = Date.now();
  const roundId = Math.floor(now / GAME_CYCLE_MS);
  const roundStart = roundId * GAME_CYCLE_MS;
  const bettingEndsAt = roundStart + GAME_BETTING_MS;

  if (gameRound.roundId !== roundId) {
    gameRound = {
      roundId,
      phase: now < bettingEndsAt ? "betting" : "result",
      bettingEndsAt,
      resultEndsAt: roundStart + GAME_CYCLE_MS,
      win: now < bettingEndsAt ? -1 : randomInt(8),
    };
    gameBets.clear();
    io.emit("gameState", getGameState());
  } else if (gameRound.phase === "betting" && now >= bettingEndsAt) {
    gameRound.phase = "result";
    gameRound.win = randomInt(8);
    io.emit("gameState", getGameState());
  }
}

syncGame();
setInterval(syncGame, 100);

const pool = process.env.DATABASE_URL
  ? new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false },
    })
  : null;

const history: Message[] = [];
const users = new Map<string, { name: string; passwordHash: string }>();
const tokens = new Map<string, string>();
const socketNames = new Map<string, string>();
const authenticated = new Map<string,string>();
const muted = new Set<string>();
let lastMail = 0;
let challenge: {hash:string; expires:number; attempts:number} | undefined;
const digest = (code:string) => createHash("sha256").update(code).digest("hex");


async function initDatabase() {
  if (!pool) return;
  await pool.query("CREATE TABLE IF NOT EXISTS lamma_groups (id UUID PRIMARY KEY, name TEXT NOT NULL, owner TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS lamma_groups_name_idx ON lamma_groups(lower(name))");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lamma_users (
      name TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL
    )
  `);
  await pool.query("ALTER TABLE lamma_users ADD COLUMN IF NOT EXISTS email TEXT, ADD COLUMN IF NOT EXISTS vip_level INTEGER NOT NULL DEFAULT 0");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS lamma_users_email_idx ON lamma_users (LOWER(email))");
  await pool.query("CREATE TABLE IF NOT EXISTS lamma_wallets (name TEXT PRIMARY KEY REFERENCES lamma_users(name), coins NUMERIC NOT NULL DEFAULT 0 CHECK(coins>=0), diamonds NUMERIC NOT NULL DEFAULT 0 CHECK(diamonds>=0), gems NUMERIC NOT NULL DEFAULT 0 CHECK(gems>=0))");
  await pool.query("CREATE TABLE IF NOT EXISTS lamma_wallet_log (id UUID PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, amount NUMERIC NOT NULL, created_at TIMESTAMPTZ DEFAULT now())");
  await pool.query("CREATE TABLE IF NOT EXISTS lamma_daily_rewards(name TEXT REFERENCES lamma_users(name), day DATE NOT NULL, PRIMARY KEY(name,day))");
  await pool.query("CREATE TABLE IF NOT EXISTS lamma_game_rewards(name TEXT REFERENCES lamma_users(name), day DATE, PRIMARY KEY(name,day))");
  const adminEmail = process.env.LAMMA_ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.LAMMA_ADMIN_PASSWORD;
  if (adminEmail && adminPassword && adminPassword.length >= 12) {
    await pool.query("INSERT INTO lamma_users(name,email,password_hash,vip_level) VALUES ($1,$2,$3,8) ON CONFLICT (name) DO UPDATE SET email=EXCLUDED.email, password_hash=EXCLUDED.password_hash, vip_level=8", ["maher",adminEmail,await bcrypt.hash(adminPassword,12)]);
  }
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS lamma_users_name_lower_idx ON lamma_users (LOWER(name))");
}

function cleanName(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 20) : "";
}

function cleanPassword(value: unknown): string {
  return typeof value === "string" ? value.slice(0, 100) : "";
}

function publishOnline() {
  io.emit("online", [...new Set(socketNames.values())]);
}

async function register(name: string, password: string, email: string) {
  if (!pool) return { error: "قاعدة البيانات غير متاحة" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "أدخل بريداً صحيحاً" };
  if (name === "maher" || email === "maherawdii@gmail.com" || email === process.env.LAMMA_ADMIN_EMAIL?.toLowerCase()) return { error: "هذا الحساب محجوز" };
  if (password.length < 8) return { error: "كلمة السر يجب أن تكون 8 أحرف على الأقل" };
  const passwordHash = await bcrypt.hash(password, 10);
  if (pool) {
    try {
      await pool.query("INSERT INTO lamma_users (name, password_hash, email) VALUES ($1, $2, $3)", [name, passwordHash, email]);
    } catch (error: unknown) {
      if (error && typeof error === "object" && "code" in error && error.code === "23505") {
        return { error: "الاسم موجود بالفعل" };
      }
      throw error;
    }
  } else {
    if (users.has(name.toLowerCase())) return { error: "الاسم موجود بالفعل" };
    users.set(name.toLowerCase(), { name, passwordHash });
  }
  return {};
}

async function login(name: string, password: string) {
  let user: { name: string; passwordHash: string } | undefined;
  if (pool) {
    const result = await pool.query("SELECT name, password_hash FROM lamma_users WHERE LOWER(name) = $1 OR LOWER(email) = $1", [name]);
    if (result.rows[0]) user = { name: result.rows[0].name, passwordHash: result.rows[0].password_hash };
  } else {
    user = users.get(name.toLowerCase());
  }
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return { error: "الاسم أو كلمة السر غير صحيحة" };
  }
  return { name: user.name };
}

io.on("connection", (socket) => {
  socket.emit("gameState", getGameState());
  socket.on("placeGameBet", (raw: unknown, ack: (r: object) => void) => {
    if (typeof ack !== "function") return;
    if (typeof raw !== "object" || raw === null) {
      ack({ error: "اختيار غير صالح" });
      return;
    }
    const input = raw as { index?: unknown; amount?: unknown };
    if (!Number.isInteger(input.index) || Number(input.index) < 0 || Number(input.index) > 7 ||
        typeof input.amount !== "string" || !/^\d{1,15}$/.test(input.amount) ||
        !["100000", "500000", "1000000", "5000000", "100000000", "1000000000"].includes(input.amount)) {
      ack({ error: "اختيار غير صالح" });
      return;
    }
    if (gameRound.phase !== "betting" || Date.now() >= gameRound.bettingEndsAt) {
      ack({ error: "انتهى وقت المراهنة" });
      return;
    }
    const index = Number(input.index);
    const previous = gameBets.get(socket.id);
    const amount = BigInt(input.amount);
    const previousAmount = previous?.index === index ? BigInt(previous.amount) : 0n;
    gameBets.set(socket.id, { index, amount: (previousAmount + amount).toString() });
    ack({ ok: true });
  });
  socket.on("enterGroup",async(raw:unknown,ack:(r:object)=>void)=>{
    if(typeof ack!=="function")return;
    if(!authenticated.has(socket.id)||!pool||typeof raw!=="string"||!/^[0-9a-f-]{36}$/i.test(raw)){ack({error:"الجروب غير متاح"});return;}
    try{
      const result=await pool.query("SELECT id,name FROM lamma_groups WHERE id=$1",[raw]);
      if(!result.rows[0]){ack({error:"الجروب غير موجود"});return;}
      for(const room of socket.rooms)if(room.startsWith("group:"))await socket.leave(room);
      await socket.join("group:"+raw);
      ack({group:result.rows[0]});
    }catch{ack({error:"تعذر الدخول"});}
  });
  socket.on("leaveGroup",async()=>{for(const room of socket.rooms)if(room.startsWith("group:"))await socket.leave(room);});
  socket.on("groupMessage",(raw:unknown)=>{
    const name=authenticated.get(socket.id);
    const room=[...socket.rooms].find(r=>r.startsWith("group:"));
    const text=typeof raw==="string"?raw.trim().slice(0,500):"";
    if(!name||!room||!text||muted.has(name))return;
    io.to(room).emit("groupMessage",{groupId:room.slice(6),id:randomUUID(),name,text,at:Date.now()});
  });
  socket.on("dailyReward",async(ack:(r:object)=>void)=>{
    if(typeof ack!=="function")return;
    const name=authenticated.get(socket.id);
    if(!name||!pool){ack({error:"سجل الدخول بحسابك"});return;}
    try{
      const result=await pool.query("WITH claim AS (INSERT INTO lamma_daily_rewards(name,day) VALUES($1,(now() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING RETURNING name), credit AS (INSERT INTO lamma_wallets(name,coins) SELECT name,1000 FROM claim ON CONFLICT(name) DO UPDATE SET coins=lamma_wallets.coins+1000 RETURNING name) INSERT INTO lamma_wallet_log(id,name,kind,amount) SELECT $2,name,'daily_reward',1000 FROM credit RETURNING id",[name,randomUUID()]);
      ack(result.rowCount?{ok:true}:{error:"استلمت مكافأة اليوم بالفعل"});
    }catch{ack({error:"تعذر استلام المكافأة"});}
  });
  socket.on("quizReward",async(raw:unknown,ack:(r:object)=>void)=>{
    if(typeof ack!=="function")return;
    const name=authenticated.get(socket.id);
    if(!name||!pool){ack({error:"سجل الدخول بحسابك"});return;}
    if(raw!=="8"){ack({error:"إجابة غير صحيحة"});return;}
    try{
      const result=await pool.query("WITH claim AS (INSERT INTO lamma_game_rewards(name,day) VALUES($1,(now() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING RETURNING name), credit AS (INSERT INTO lamma_wallets(name,coins) SELECT name,500 FROM claim ON CONFLICT(name) DO UPDATE SET coins=lamma_wallets.coins+500 RETURNING name) INSERT INTO lamma_wallet_log(id,name,kind,amount) SELECT $2,name,'quiz_reward',500 FROM credit RETURNING id",[name,randomUUID()]);
      ack(result.rowCount?{ok:true}:{error:"استلمت مكافأة التحدي اليوم"});
    }catch{ack({error:"تعذر استلام المكافأة"});}
  });
  socket.on("wallet", async (ack: (r:object)=>void)=>{
    if(typeof ack!=="function")return;
    const name=authenticated.get(socket.id);
    if(!name||!pool){ack({error:"سجل الدخول بحسابك"});return;}
    try {
      await pool.query("INSERT INTO lamma_wallets(name) VALUES($1) ON CONFLICT DO NOTHING",[name]);
      const result=await pool.query("SELECT coins::text,diamonds::text,gems::text FROM lamma_wallets WHERE name=$1",[name]);
      const log=await pool.query("SELECT kind,amount::text,created_at FROM lamma_wallet_log WHERE name=$1 ORDER BY created_at DESC LIMIT 30",[name]);
      ack({...result.rows[0],log:log.rows});
    }catch{ack({error:"تعذر تحميل المحفظة"});}
  });
  socket.on("convertDiamonds",async(raw:unknown,ack:(r:object)=>void)=>{
    if(typeof ack!=="function")return;
    const name=authenticated.get(socket.id);
    if(!name||!pool||typeof raw!=="string"||!/^\d{1,60}$/.test(raw)||!/[1-9]/.test(raw)||!raw.endsWith("0")){ack({error:"أدخل مضاعفات عشرة ألماسات"});return;}
    try{
      const result=await pool.query("WITH changed AS (UPDATE lamma_wallets SET diamonds=diamonds-$2::numeric,coins=coins+$2::numeric*3/10 WHERE name=$1 AND diamonds >= $2::numeric RETURNING name) INSERT INTO lamma_wallet_log(id,name,kind,amount) SELECT $3,name,'convert',$2::numeric FROM changed RETURNING id",[name,raw,randomUUID()]);
      ack(result.rowCount?{ok:true}:{error:"الرصيد غير كاف"});
    }catch{ack({error:"تعذر التحويل"});}
  });
  socket.on("sendGift",async(input:{target?:string;gift?:string},ack:(r:object)=>void)=>{
    if(typeof ack!=="function")return;
    const name=authenticated.get(socket.id),target=cleanName(input?.target);
    const prices:Record<string,string>={rose:"1000",car:"100000",palace:"1000000"};
    const price=Object.prototype.hasOwnProperty.call(prices,input?.gift||"")?prices[input.gift!]:undefined;
    if(!name||!pool||!target||target===name||!price){ack({error:"هدية أو مستلم غير صالح"});return;}
    try{
      const result=await pool.query("WITH debit AS (UPDATE lamma_wallets SET coins=coins-$3::numeric WHERE name=$1 AND coins >= $3::numeric AND EXISTS(SELECT 1 FROM lamma_users WHERE name=$2) RETURNING name), credit AS (INSERT INTO lamma_wallets(name,diamonds) SELECT $2,$3::numeric FROM debit ON CONFLICT(name) DO UPDATE SET diamonds=lamma_wallets.diamonds+EXCLUDED.diamonds RETURNING name), logged AS (INSERT INTO lamma_wallet_log(id,name,kind,amount) SELECT $4,name,'gift_received',$3::numeric FROM credit RETURNING id) INSERT INTO lamma_wallet_log(id,name,kind,amount) SELECT $5,name,'gift_sent',$3::numeric FROM debit RETURNING id",[name,target,price,randomUUID(),randomUUID()]);
      ack(result.rowCount?{ok:true}:{error:"الرصيد غير كاف أو المستلم غير موجود"});
    }catch{ack({error:"تعذر إرسال الهدية"});}
  });
  socket.on("createGroup", async (raw: unknown, ack: (r: object)=>void) => {
    if(typeof ack !== "function") return;
    const owner=authenticated.get(socket.id);
    if(!owner || !pool){ack({error:"سجل الدخول بحسابك"});return;}
    const name=typeof raw==="string"?raw.trim().slice(0,60):"";
    if(name.length<2){ack({error:"أدخل اسم جروب صالح"});return;}
    try {
      const result=await pool.query("INSERT INTO lamma_groups(id,name,owner) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id,name",[randomUUID(),name,owner]);
      ack(result.rows[0]?{group:result.rows[0]}:{error:"اسم الجروب مستخدم"});
    } catch {ack({error:"تعذر إنشاء الجروب"});}
  });
  socket.on("searchGroups", async (raw: unknown, ack: (r: object)=>void) => {
    if(typeof ack !== "function") return;
    if(!authenticated.has(socket.id)||!pool){ack({error:"سجل الدخول بحسابك"});return;}
    const query=typeof raw==="string"?raw.trim().toLowerCase().slice(0,60):"";
    if(!query){ack({groups:[]});return;}
    try {
      const result=await pool.query("SELECT id,name FROM lamma_groups WHERE strpos(lower(name),$1)>0 ORDER BY name LIMIT 30",[query]);
      ack({groups:result.rows});
    } catch {ack({error:"تعذر البحث عن الجروبات"});}
  });
  socket.on("profileSelf", async (ack: (r: object) => void) => {
    if (typeof ack !== "function") return;
    const name = authenticated.get(socket.id);
    if (!name || !pool) { ack({error:"سجل الدخول بحسابك"}); return; }
    try {
      const result = await pool.query("SELECT name,email,vip_level FROM lamma_users WHERE name=$1",[name]);
      ack(result.rows[0] || {error:"الحساب غير موجود"});
    } catch { ack({error:"تعذر تحميل الملف الشخصي"}); }
  });
  socket.on("searchUsers", async (raw: unknown, ack: (r: object) => void) => {
    if (typeof ack !== "function") return;
    if (!authenticated.has(socket.id) || !pool) { ack({error:"سجل الدخول بحسابك"}); return; }
    const query = cleanName(raw);
    if (!query) { ack({users:[]}); return; }
    try {
      const result = await pool.query("SELECT name FROM lamma_users WHERE strpos(lower(name),$1)>0 ORDER BY name LIMIT 30",[query]);
      ack({users:result.rows.map(row=>row.name)});
    } catch { ack({error:"تعذر البحث"}); }
  });
  socket.on("emailTest", async (ack: (r:{ok:boolean;message:string})=>void) => {
    if(typeof ack !== "function") return;
    if(!authenticated.has(socket.id) || authenticated.get(socket.id)!=="maher" || !pool || !process.env.RESEND_API_KEY || !process.env.LAMMA_ADMIN_EMAIL) {ack({ok:false,message:"يلزم دخول المدير وإعداد البريد"});return;}
    if(Date.now()-lastMail<60000){ack({ok:false,message:"انتظر دقيقة"});return;}
    lastMail=Date.now();
    const code=String(randomInt(100000,1000000));
    try {
      const response=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+process.env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from:"Lamma Chat <onboarding@resend.dev>",to:[process.env.LAMMA_ADMIN_EMAIL],subject:"رمز اختبار لمة العرب",text:"رمز الاختبار: "+code+" صالح لمدة خمس دقائق"})});
      if(!response.ok){ack({ok:false,message:"رفض مزود البريد الطلب ("+response.status+")"});return;}
      challenge={hash:digest(code),expires:Date.now()+300000,attempts:5};
      ack({ok:true,message:"قبل مزود البريد طلب الإرسال. تحقق من صندوق البريد."});
    } catch {ack({ok:false,message:"تعذر الاتصال بمزود البريد"});}
  });
  socket.on("emailTestVerify",(code:unknown,ack:(r:{ok:boolean;message:string})=>void)=>{
    if(typeof ack!=="function")return;
    if(authenticated.get(socket.id)!=="maher" || !challenge || challenge.expires<Date.now() || challenge.attempts<=0){ack({ok:false,message:"الرمز غير متاح أو منتهي"});return;}
    challenge.attempts--;
    if(typeof code!=="string" || !/^\d{6}$/.test(code) || digest(code)!==challenge.hash){ack({ok:false,message:"رمز غير صحيح"});return;}
    challenge=undefined;ack({ok:true,message:"نجح اختبار تأكيد البريد"});
  });
  socket.on("logout", (raw: unknown) => {
    const token = typeof raw === "string" ? raw : "";
    if (token && tokens.get(token) === authenticated.get(socket.id)) tokens.delete(token);
    for (const room of socket.rooms) if (room.startsWith("group:")) void socket.leave(room);
    authenticated.delete(socket.id); socketNames.delete(socket.id); publishOnline();
  });

  socket.on("join", async (input: JoinInput, ack: (reply: JoinReply) => void) => {
    try {
      let name = "";
      let token: string | undefined;
      const mode = input?.mode;

      if (mode === "token" && input.token) {
        name = tokens.get(input.token) || "";
        if (!name) {
          ack({ error: "انتهت الجلسة، سجّل الدخول من جديد", name: "", history: [] });
          return;
        }
      } else if (mode === "register") {
        name = cleanName(input.name);
        const password = cleanPassword(input.password);
        if (!name || !password) {
          ack({ error: "أدخل الاسم وكلمة السر", name: "", history: [] });
          return;
        }
        const result = await register(name, password, typeof input.email === "string" ? input.email.trim().toLowerCase().slice(0,254) : "");
        if (result.error) {
          ack({ error: result.error, name: "", history: [] });
          return;
        }
      } else if (mode === "login") {
        name = typeof (input.email || input.name) === "string" ? (input.email || input.name || "").trim().toLowerCase().slice(0,254) : "";
        const password = cleanPassword(input.password);
        if (!name || !password) {
          ack({ error: "أدخل الاسم وكلمة السر", name: "", history: [] });
          return;
        }
        const result = await login(name, password);
        if (result.error) {
          ack({ error: result.error, name: "", history: [] });
          return;
        }
        name = result.name || name;
      } else {
        name = cleanName(input?.name) || `ضيف ${randomUUID().slice(0, 4)}`;
        if (name === "maher") { ack({error:"الاسم محجوز",name:"",history:[]}); return; }
        if (pool) {
          const result = await pool.query("SELECT 1 FROM lamma_users WHERE LOWER(name) = $1", [name]);
          if (result.rows.length > 0) {
            ack({ error: "هذا الاسم للحسابات المسجلة", name: "", history: [] });
            return;
          }
        } else if (users.has(name.toLowerCase())) {
          ack({ error: "هذا الاسم للحسابات المسجلة", name: "", history: [] });
          return;
        }
      }

      if (mode === "register" || mode === "login") {
        token = randomUUID();
        tokens.set(token, name);
      }

      for (const room of socket.rooms) if (room.startsWith("group:")) await socket.leave(room);
      socketNames.set(socket.id, name);
      authenticated.delete(socket.id);
      if (mode === "login" || mode === "register" || mode === "token") authenticated.set(socket.id,name);
      publishOnline();
      const vipLevel = pool && (mode === "login" || mode === "register" || mode === "token") ? Number((await pool.query("SELECT vip_level FROM lamma_users WHERE name=$1",[name])).rows[0]?.vip_level || 0) : 0;
      ack({ name, token: token || (mode === "token" ? input.token : undefined), vipLevel, history: history.slice(-100) });
    } catch {
      ack({ error: "تعذر إكمال الدخول", name: "", history: [] });
    }
  });

  socket.on("admin", async (input: {action?:string;name?:string}, ack?: (r: {ok:boolean})=>void) => {
    try {
      const actor=authenticated.get(socket.id);
      if (actor !== "maher" || !pool) { ack?.({ok:false}); return; }
      const target=cleanName(input?.name);
      if(input?.action==="clear"){history.length=0;io.emit("historyCleared");}
      else if(target && target!==actor && input?.action==="mute"){muted.add(target);}
      else if(target && input?.action==="unmute"){muted.delete(target);}
      else if(target && target!==actor && input?.action==="kick"){for(const [id,n] of socketNames) if(n===target) io.sockets.sockets.get(id)?.disconnect(true);}
      else {ack?.({ok:false});return;}
      ack?.({ok:true});
    } catch {ack?.({ok:false});}
  });
  socket.on("message", (raw: unknown) => {
    const name = socketNames.get(socket.id);
    if (!name || muted.has(name)) return;
    const text = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").slice(0, 500) : "";
    if (!text) return;
    const message: Message = { id: randomUUID(), name, text, at: Date.now() };
    history.push(message);
    if (history.length > 100) history.shift();
    io.emit("message", message);
  });

  socket.on("disconnect", () => {
    authenticated.delete(socket.id);
    socketNames.delete(socket.id);
    publishOnline();
  });
});

app.get("/health", (_request, response) => response.status(200).json({ ok: true }));
app.use(express.static(distDir));
app.get("*", (_request, response) => response.sendFile(path.join(distDir, "index.html")));

initDatabase()
  .catch((error) => {
    console.error("Database initialization failed:", error);
  })
  .finally(() => {
    httpServer.listen(port, "0.0.0.0", () => {
      console.log(`Server listening on port ${port}`);
    });
  });
