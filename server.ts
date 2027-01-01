import express from "express";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Server } from "socket.io";
import bcrypt from "bcryptjs";
import pg from "pg";

type Message = { id: string; name: string; text: string; at: number };
type JoinInput = { mode?: "guest" | "login" | "register" | "token"; name?: string; password?: string; token?: string };
type JoinReply = { error?: string; name: string; token?: string; history: Message[] };

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);
const port = Number(process.env.PORT || 3000);
const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(here, "dist");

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

async function initDatabase() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lamma_users (
      name TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL
    )
  `);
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

async function register(name: string, password: string) {
  if (password.length < 4) return { error: "كلمة السر يجب أن تكون 4 أحرف على الأقل" };
  const passwordHash = await bcrypt.hash(password, 10);
  if (pool) {
    try {
      await pool.query("INSERT INTO lamma_users (name, password_hash) VALUES ($1, $2)", [name, passwordHash]);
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
    const result = await pool.query("SELECT name, password_hash FROM lamma_users WHERE LOWER(name) = $1", [name]);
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
  socket.on("logout", (raw: unknown) => {
    const token = typeof raw === "string" ? raw : "";
    if (token) tokens.delete(token);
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
        const result = await register(name, password);
        if (result.error) {
          ack({ error: result.error, name: "", history: [] });
          return;
        }
      } else if (mode === "login") {
        name = cleanName(input.name);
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

      socketNames.set(socket.id, name);
      publishOnline();
      ack({ name, token, history: history.slice(-100) });
    } catch {
      ack({ error: "تعذر إكمال الدخول", name: "", history: [] });
    }
  });

  socket.on("message", (raw: unknown) => {
    const name = socketNames.get(socket.id);
    if (!name) return;
    const text = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").slice(0, 500) : "";
    if (!text) return;
    const message: Message = { id: randomUUID(), name, text, at: Date.now() };
    history.push(message);
    if (history.length > 100) history.shift();
    io.emit("message", message);
  });

  socket.on("disconnect", () => {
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
