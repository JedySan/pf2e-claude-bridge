// Звуки: свой звук на любой предмет существа (удар, способность, заклинание) и звук «прямо сейчас».
// Звук предмета хранится во флаге flags["pf2e-claude-bridge"].sound = { src, volume }.
// Играет активный ГМ и рассылает всем игрокам — поэтому звук слышат все и ровно один раз.
import { MODULE_ID, findScene } from "./util.js";

const BASE = `modules/${MODULE_ID}/sounds`;
/** Встроенные звуки модуля: короткое имя → файл. */
export const PRESETS = {
  "rovagug/jaws": `${BASE}/rovagug/jaws_crunch.ogg`,      // хруст камня, укус жвалами
  "rovagug/tail": `${BASE}/rovagug/tail_slam.ogg`,        // тяжёлый удар, осыпь камней
  "rovagug/quake": `${BASE}/rovagug/quake_rift.ogg`,      // землетрясение, раскол земли
  "rovagug/roar": `${BASE}/rovagug/roar.ogg`,             // рёв чудовища
  "rovagug/devour": `${BASE}/rovagug/devour.ogg`,         // чавкающий укус
  "rovagug/swallow": `${BASE}/rovagug/swallow.ogg`,       // глоток
  "rovagug/burst": `${BASE}/rovagug/shell_burst.ogg`,     // взрыв, обвал
};
const AUDIO = /\.(ogg|mp3|wav|webm|m4a|flac|opus)$/i;

const resolveSrc = (s) => PRESETS[s] ?? s;

/** Сыграть звук у всех. */
export function playForAll(src, volume = 0.8) {
  const AH = foundry.audio?.AudioHelper ?? globalThis.AudioHelper;
  return AH.play({ src: resolveSrc(src), volume, autoplay: true, loop: false }, true);
}

// Играет только один клиент — активный ГМ, иначе звук задвоится.
const iAmSoundMaster = () => {
  const gm = game.users.activeGM ?? game.users.find((u) => u.isGM && u.active);
  return gm?.id === game.user.id;
};

// Сообщения, на которые звук не нужен: урон (звук уже был на атаке) и чужие спасброски против способности.
const SKIP_CONTEXT = new Set(["damage-roll", "saving-throw", "damage-taken", "flat-check"]);

function itemOf(message) {
  try {
    if (message.item) return message.item;
  } catch { /* у некоторых сообщений getter бросает */ }
  const uuid = message.flags?.pf2e?.origin?.uuid;
  return uuid ? fromUuidSync(uuid) : null;
}

export function registerSoundHooks() {
  Hooks.on("createChatMessage", (message) => {
    if (!iAmSoundMaster()) return;
    const ctx = message.flags?.pf2e?.context?.type;
    if (ctx && SKIP_CONTEXT.has(ctx)) return;
    const item = itemOf(message);
    const cfg = item?.getFlag?.(MODULE_ID, "sound");
    if (!cfg?.src) return;
    // Только когда предмет применяет его владелец (не спасбросок цели и т. п.).
    // У синтетического актёра токена тот же _id, что у базового, — сравнение работает и для них.
    const speakerActor = message.speaker?.actor;
    if (speakerActor && item.actor?.id && speakerActor !== item.actor.id) return;
    playForAll(cfg.src, cfg.volume ?? 0.8);
  });
}

// ---------- Команды для Claude ----------

function resolveActor(ref, sceneRef) {
  const scene = findScene(sceneRef);
  const lc = (s) => String(s ?? "").toLowerCase().trim();
  const want = lc(ref);
  if (scene) {
    const t = scene.tokens.get(ref)
      ?? scene.tokens.find((t) => lc(t.name) === want)
      ?? scene.tokens.find((t) => lc(t.name).includes(want));
    if (t?.actor) return t.baseActor ?? t.actor;
  }
  const a = game.actors.get(ref) ?? game.actors.find((a) => lc(a.name) === want)
    ?? game.actors.find((a) => lc(a.name).includes(want));
  if (!a) throw new Error(`Не найден ни токен, ни актёр «${ref}»`);
  return a;
}

function findAnyItem(actor, ref) {
  const lc = (s) => String(s ?? "").toLowerCase().trim();
  const want = lc(ref);
  const byId = actor.items.get(ref);
  if (byId) return byId;
  let found = actor.items.filter((i) => lc(i.name) === want);
  if (!found.length) found = actor.items.filter((i) => lc(i.name).includes(want));
  if (found.length === 1) return found[0];
  if (!found.length) throw new Error(`У «${actor.name}» нет «${ref}»`);
  throw new Error(`«${ref}» неоднозначно у «${actor.name}»: ${found.map((i) => `${i.name} (${i.id})`).join(", ")}`);
}

export const soundHandlers = {
  /** Встроенные звуки и аудиофайлы в папке данных Foundry. */
  "list-sounds": async ({ folder }) => {
    const out = { presets: Object.keys(PRESETS) };
    if (folder) {
      const FP = foundry.applications?.apps?.FilePicker?.implementation ?? FilePicker;
      const r = await FP.browse("data", folder);
      out.folder = folder;
      out.files = r.files.filter((f) => AUDIO.test(f)).map((f) => decodeURIComponent(f));
      out.dirs = r.dirs.map((d) => decodeURIComponent(d));
    }
    return out;
  },

  /** Назначить звук предмету существа (удару, способности, заклинанию); без sound — снять. */
  "set-item-sound": async ({ scene, who, items }) => {
    const actor = resolveActor(who, scene);
    const done = [];
    for (const { item, sound, volume } of items) {
      const it = findAnyItem(actor, item);
      if (!sound) { await it.unsetFlag(MODULE_ID, "sound"); done.push(`${it.name}: без звука`); continue; }
      const src = resolveSrc(sound);
      await it.setFlag(MODULE_ID, "sound", { src, volume: volume ?? 0.8 });
      done.push(`${it.name}: ${sound}`);
    }
    return { who: actor.name, set: done };
  },

  /** Сыграть звук у всех прямо сейчас. */
  "play-sound": async ({ sound, volume }) => {
    await playForAll(sound, volume ?? 0.8);
    return { played: resolveSrc(sound) };
  },
};
