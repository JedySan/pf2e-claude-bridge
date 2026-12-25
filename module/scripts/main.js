// Умный помощник — клиентская часть.
// Работает только у ГМа: подключается к локальному MCP-серверу по WebSocket
// и выполняет его команды через API Foundry / pf2e.
import { MODULE_ID } from "./util.js";
import { sceneHandlers } from "./handlers/scene.js";
import { encounterHandlers } from "./handlers/encounter.js";
import { statusHandlers } from "./handlers/status.js";
import { forgeHandlers } from "./handlers/forge.js";
import { playHandlers } from "./handlers/play.js";
import { mapHandlers } from "./handlers/maps.js";
import { inventoryHandlers } from "./handlers/inventory.js";
import { soundHandlers, registerSoundHooks } from "./sounds.js";
import { registerMapsUI } from "./maps-ui.js";
import { registerStatsSettings } from "./stats.js";
import { registerAutomationSettings, registerAutomationHooks } from "./automation.js";
import { createIndicator } from "./indicator.js";
import { undoGroup } from "./undo.js";
import { registerChatButtons } from "./chat-buttons.js";
import { restoreQueue } from "./queue.js";

const HANDLERS = { ...sceneHandlers, ...encounterHandlers, ...statusHandlers, ...forgeHandlers, ...playHandlers, ...mapHandlers, ...inventoryHandlers, ...soundHandlers };
const RECONNECT_MS = 5000;
const UNDOABLE = new Set(["set-condition", "apply-effect", "remove-effect", "apply-damage", "heal"]);
// Команды инвентаря: в снимок для отмены попадают ещё предметы и монеты.
const INVENTORY_UNDOABLE = new Set(["remove-item", "transfer-item", "pay", "equip-item", "set-runes", "add-loot"]);

let socket = null;
let reconnectTimer = null;
let status = "off"; // off | connecting | connected | error

// ---------- Настройки ----------

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "port", {
    name: "Порт моста",
    hint: "Должен совпадать с PF2E_BRIDGE_PORT в конфиге Claude Desktop (по умолчанию 47811).",
    scope: "client", config: true, type: Number, default: 47811,
    onChange: () => reconnect(),
  });
  game.settings.register(MODULE_ID, "secret", {
    name: "Секрет",
    hint: "Должен совпадать с PF2E_BRIDGE_SECRET в конфиге Claude Desktop.",
    scope: "client", config: true, type: String, default: "",
    onChange: () => reconnect(),
  });
  game.settings.register(MODULE_ID, "enabled", {
    name: "Подключаться к Claude",
    scope: "client", config: true, type: Boolean, default: true,
    onChange: () => reconnect(),
  });

  // Автоматика работает и без подключения к Claude — регистрируем у всех клиентов,
  // но применяет эффекты только активный ГМ.
  registerAutomationSettings();
  registerStatsSettings();
  registerAutomationHooks();
  registerChatButtons();
  registerMapsUI();
  registerSoundHooks();
});

Hooks.once("ready", () => {
  const mod = game.modules.get(MODULE_ID);
  if (mod) mod.api = { status: () => status, reconnect, handlers: HANDLERS };

  if (!game.user.isGM) return;
  if (game.system.id !== "pf2e") {
    ui.notifications.warn("Умный помощник рассчитан на систему pf2e — часть инструментов не будет работать.");
  }
  createIndicator(() => {
    ui.notifications.info("Умный помощник: переподключаюсь…");
    reconnect();
  }, (on) => {
    // Тот же флаг, что «Подключаться к Claude» в настройках: onChange сам переподключит или отключит.
    game.settings.set(MODULE_ID, "enabled", on);
    ui.notifications.info(on ? "Умный помощник: связь включена" : "Умный помощник: связь выключена — автоматика работает дальше");
  });
  restoreQueue();
  connect();
});

// ---------- Соединение ----------

let everConnected = false;

function setStatus(s, note) {
  if (s === status) return;
  status = s;
  Hooks.callAll(`${MODULE_ID}.status`, s);
  // Уведомление — только при первом подключении и при потере связи; дальше хватает плашки.
  if (s === "connected" && !everConnected) ui.notifications.info("Умный помощник: подключено");
  if (s === "connected") everConnected = true;
  if (s === "error" && note) console.warn(`[${MODULE_ID}]`, note);
}

function connect() {
  clearTimeout(reconnectTimer);
  if (!game.settings.get(MODULE_ID, "enabled")) return setStatus("off");

  const secret = game.settings.get(MODULE_ID, "secret");
  if (!secret) {
    ui.notifications.warn("Умный помощник: задайте секрет в настройках модуля.");
    return setStatus("off");
  }

  const port = game.settings.get(MODULE_ID, "port");
  setStatus("connecting");
  let ws;
  try {
    ws = new WebSocket(`ws://127.0.0.1:${port}`);
  } catch (e) {
    setStatus("error", e.message);
    return scheduleReconnect();
  }
  socket = ws;
  // События старого сокета (после reconnect) не должны трогать новый.
  const current = () => socket === ws;

  ws.addEventListener("open", () => {
    if (!current()) return;
    ws.send(JSON.stringify({
      type: "hello",
      secret,
      info: {
        world: game.world.title,
        user: game.user.name,
        system: game.system.id,
        moduleVersion: game.modules.get(MODULE_ID)?.version,
      },
    }));
  });

  ws.addEventListener("message", async (ev) => {
    if (!current()) return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === "welcome") return setStatus("connected");
    if (msg.type === "request") return handleRequest(msg);
  });

  ws.addEventListener("close", (ev) => {
    if (!current()) return;
    socket = null;
    if (ev.code === 4003) {
      ui.notifications.error("Умный помощник: неверный секрет — проверьте настройки модуля.");
      return setStatus("error", "bad secret");
    }
    if (status === "connected") ui.notifications.warn("Умный помощник: связь потеряна, переподключаюсь…");
    setStatus("connecting");
    scheduleReconnect();
  });

  // Пока Claude Desktop закрыт, ошибки подключения — нормальное состояние.
  ws.addEventListener("error", () => {});
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, RECONNECT_MS);
}

function reconnect() {
  if (socket) { try { socket.close(); } catch {} }
  socket = null;
  setStatus("off");
  connect();
}

async function handleRequest({ id, method, params }) {
  const reply = (payload) => socket?.readyState === 1 && socket.send(JSON.stringify({ type: "response", id, ...payload }));
  const handler = HANDLERS[method];
  if (!handler) {
    return reply({ ok: false, error: `Модуль не знает команду «${method}» — обновите модуль в Foundry до версии сервера.` });
  }
  try {
    // В историю отмены — команды, которые меняют HP, состояния, эффекты и инвентарь.
    // Остальные (чтение, карты, Кузня) выполняются сразу и не ждут очереди автоматики.
    const p = params ?? {};
    const whom = p.tokens ?? p.who ?? p.token ?? (p.from && p.to ? `${p.from} → ${p.to}` : undefined);
    const label = `Claude: ${method}${whom ? " → " + [].concat(whom).join(", ") : ""}`;
    const result = UNDOABLE.has(method)
      ? await undoGroup(label, () => handler(p))
      : INVENTORY_UNDOABLE.has(method)
        ? await undoGroup(label, () => handler(p), { inventory: true })
        : await handler(p);
    reply({ ok: true, result });
  } catch (e) {
    console.error(`[${MODULE_ID}] ${method}`, e);
    reply({ ok: false, error: e?.message ?? String(e) });
  }
}
