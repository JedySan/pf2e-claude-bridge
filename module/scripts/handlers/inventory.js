// Инвентарь героев, NPC и сундуков: просмотр, удаление, передача, оплата, экипировка, руны.
// Все изменяющие команды отменяемы (undo.js снимает предметы и монеты актёров до и после).
import { findScene } from "../util.js";
import { track } from "../undo.js";
import { WEAPON_PROPERTY_RUNES, ARMOR_PROPERTY_RUNES } from "../rune-data.js";

const PHYSICAL = ["weapon", "armor", "shield", "equipment", "consumable", "treasure", "backpack", "book"];
const TYPE_RU = {
  weapon: "оружие", armor: "доспех", shield: "щит", equipment: "снаряжение", consumable: "расходник",
  treasure: "ценность", backpack: "контейнер", book: "книга",
};
const DENOMS = ["pp", "gp", "sp", "cp"];
const DENOM_RU = { pp: "пм", gp: "зм", sp: "см", cp: "мм" };

const lc = (s) => String(s ?? "").toLowerCase().trim();
const isPhysical = (i) => PHYSICAL.includes(i.type);

// ---------- Поиск актёра и предмета ----------

/**
 * Актёр по ссылке: сначала токен на сцене (ID или имя), затем актёр мира (ID или имя).
 * Героев обычно ищут по имени — они могут и не стоять на сцене.
 */
export function resolveActor(ref, sceneRef) {
  if (!ref) throw new Error("Не указано, чей инвентарь");
  const scene = findScene(sceneRef);
  const want = lc(ref);
  if (scene) {
    const t = scene.tokens.get(ref);
    if (t?.actor) return t.actor;
    let found = scene.tokens.filter((t) => lc(t.name) === want);
    if (!found.length) found = scene.tokens.filter((t) => lc(t.name).includes(want));
    // Несколько токенов одного героя (связанный актёр) — это один и тот же инвентарь.
    const actors = [...new Set(found.map((t) => t.actor).filter(Boolean))];
    if (actors.length === 1) return actors[0];
    if (actors.length > 1 && found.length) {
      throw new Error(`«${ref}» неоднозначно на сцене: ${found.map((t) => `${t.name} (${t.id})`).join(", ")}`);
    }
  }
  const byId = game.actors.get(ref);
  if (byId) return byId;
  let list = game.actors.filter((a) => lc(a.name) === want);
  if (!list.length) list = game.actors.filter((a) => lc(a.name).includes(want));
  if (list.length > 1) {
    // Предпочесть героев: «Олег» не должен путаться с NPC «Олег-трактирщик».
    const pcs = list.filter((a) => a.type === "character");
    if (pcs.length === 1) return pcs[0];
    throw new Error(`«${ref}» неоднозначно: ${list.slice(0, 8).map((a) => `${a.name} (${a.id})`).join(", ")}`);
  }
  if (!list.length) throw new Error(`Не найден ни токен, ни актёр «${ref}»`);
  return list[0];
}

const altNames = (i) => [i.name, i.flags?.babele?.originalName, i._source?.name].filter(Boolean).map(lc);

/** Физический предмет актёра по ID или названию (рус. или англ.). */
export function findItem(actor, ref, { types } = {}) {
  if (!ref) throw new Error("Не указан предмет");
  const pool = actor.items.filter((i) => isPhysical(i) && (!types || types.includes(i.type)));
  const byId = pool.find((i) => i.id === ref);
  if (byId) return byId;
  const want = lc(ref);
  let found = pool.filter((i) => altNames(i).includes(want));
  if (!found.length) found = pool.filter((i) => altNames(i).some((n) => n.includes(want)));
  if (found.length === 1) return found[0];
  if (!found.length) throw new Error(`У «${actor.name}» нет предмета «${ref}»`);
  throw new Error(`«${ref}» неоднозначно у «${actor.name}»: ${found.slice(0, 10).map((i) => `${i.name} ×${i.quantity ?? 1} (${i.id})`).join(", ")} — укажите ID`);
}

// ---------- Описание ----------

function coinsOf(actor) {
  const c = actor.inventory?.coins ?? {};
  const out = {};
  for (const d of DENOMS) out[d] = c[d] ?? 0;
  return out;
}
const coinsText = (c) => DENOMS.filter((d) => c[d]).map((d) => `${c[d]} ${DENOM_RU[d]}`).join(" ") || "0";
const copperOf = (c) => (c.pp ?? 0) * 1000 + (c.gp ?? 0) * 100 + (c.sp ?? 0) * 10 + (c.cp ?? 0);

function runeLabel(kind, slug) {
  const table = kind === "armor" ? ARMOR_PROPERTY_RUNES : WEAPON_PROPERTY_RUNES;
  const key = table[slug]?.[0];
  if (!key) return slug;
  const t = game.i18n.localize(key);
  return t && t !== key ? t : slug;
}

function runesText(item) {
  const r = item.system?.runes;
  if (!r || !["weapon", "armor"].includes(item.type)) return undefined;
  const parts = [];
  if (r.potency) parts.push(`+${r.potency}`);
  if (item.type === "weapon" && r.striking) parts.push(["", "разящая", "отлично разящая", "превосходно разящая"][r.striking] ?? `разящая ${r.striking}`);
  if (item.type === "armor" && r.resilient) parts.push(["", "прочная", "отлично прочная", "превосходно прочная"][r.resilient] ?? `прочная ${r.resilient}`);
  for (const p of r.property ?? []) parts.push(runeLabel(item.type, p));
  return parts.length ? parts.join(", ") : "без рун";
}

function carryText(item) {
  const e = item.system?.equipped ?? {};
  switch (e.carryType) {
    case "held": return `в руках (${e.handsHeld || 1})`;
    case "worn": return e.inSlot ? "надето" : "при себе";
    case "stowed": return `в «${item.container?.name ?? "контейнере"}»`;
    case "dropped": return "брошено";
    case "attached": return "прикреплено";
    default: return e.carryType ?? "";
  }
}

function describeItem(item) {
  const isCoin = item.type === "treasure" && item.isCurrency;
  const d = {
    id: item.id,
    name: item.name,
    type: TYPE_RU[item.type] ?? item.type,
    qty: item.quantity ?? item.system?.quantity ?? 1,
  };
  if (!isCoin) {
    d.carry = carryText(item);
    if (item.system?.equipped?.invested) d.invested = true;
    else if (item.system?.traits?.value?.includes("invested")) d.invested = false;
    const lvl = item.system?.level?.value;
    if (lvl) d.level = lvl;
    const runes = runesText(item);
    if (runes) d.runes = runes;
    if (item.system?.containerId && item.type !== "backpack") d.in = item.container?.name;
  }
  return d;
}

function summary(actor) {
  return { who: actor.name, coins: coinsText(coinsOf(actor)) };
}

// ---------- Команды ----------

export const inventoryHandlers = {
  /** Инвентарь: монеты, предметы (кол-во, где лежит/надето, вложено ли, руны), нагрузка. */
  "get-inventory": async ({ scene, who, query, types }) => {
    const actor = resolveActor(who, scene);
    let items = actor.items.filter((i) => isPhysical(i) && !(i.type === "treasure" && i.isCurrency));
    if (types?.length) items = items.filter((i) => types.includes(i.type));
    if (query) {
      const q = lc(query);
      items = items.filter((i) => altNames(i).some((n) => n.includes(q)));
    }
    items.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, "ru") : PHYSICAL.indexOf(a.type) - PHYSICAL.indexOf(b.type)));
    let bulk;
    try {
      const b = actor.inventory?.bulk;
      if (b) bulk = `${b.value?.toString?.() ?? b.value} / ${b.encumberedAfter ?? "?"} (перегруз после), макс. ${b.max ?? "?"}`;
    } catch { /* нет нагрузки у сундука */ }
    return { who: actor.name, type: actor.type, coins: coinsText(coinsOf(actor)), bulk, count: items.length, items: items.map(describeItem) };
  },

  /** Убрать предмет совсем или уменьшить количество (использовал, потерял, продал). */
  "remove-item": async ({ scene, who, item, quantity }) => {
    const actor = resolveActor(who, scene);
    const it = findItem(actor, item);
    const have = it.quantity ?? 1;
    const n = quantity ?? have;
    if (n <= 0) throw new Error("Количество должно быть больше нуля");
    if (n > have) throw new Error(`У «${actor.name}» только ${have} × «${it.name}»`);
    track(actor);
    if (it.type === "backpack" && n >= have && actor.items.some((i) => i.system?.containerId === it.id)) {
      // Содержимое удаляемого контейнера не пропадает — высыпается «при себе».
      const inside = actor.items.filter((i) => i.system?.containerId === it.id);
      await actor.updateEmbeddedDocuments("Item", inside.map((i) => ({ _id: i.id, "system.containerId": null, "system.equipped.carryType": "worn" })));
    }
    if (n >= have) await it.delete();
    else await it.update({ "system.quantity": have - n });
    return { ...summary(actor), removed: `${it.name} ×${n}`, left: Math.max(0, have - n) };
  },

  /** Передать предмет от одного актёра другому (герой → герой, сундук → герой и т. д.). */
  "transfer-item": async ({ scene, from, to, item, quantity, container }) => {
    const src = resolveActor(from, scene);
    const dst = resolveActor(to, scene);
    if (src === dst) throw new Error("Источник и получатель совпадают");
    const it = findItem(src, item);
    const have = it.quantity ?? 1;
    const n = quantity ?? have;
    if (n <= 0 || n > have) throw new Error(`У «${src.name}» ${have} × «${it.name}», нельзя передать ${n}`);
    let containerId;
    if (container) containerId = findItem(dst, container, { types: ["backpack"] }).id;
    track(src);
    track(dst);
    let moved = null;
    if (typeof src.transferItemToActor === "function") {
      moved = await src.transferItemToActor(dst, it, n, containerId);
    }
    if (!moved) {
      // Запасной путь: копия у получателя, у отдающего — минус количество.
      const data = it.toObject();
      delete data._id;
      data.system.quantity = n;
      data.system.equipped = { carryType: containerId ? "stowed" : "worn", handsHeld: 0, inSlot: false };
      data.system.containerId = containerId ?? null;
      [moved] = await dst.createEmbeddedDocuments("Item", [data]);
      if (src.items.get(it.id)) {
        if (n >= have) await it.delete();
        else await it.update({ "system.quantity": have - n });
      }
    }
    return { item: `${it.name} ×${n}`, from: src.name, to: dst.name, toHas: moved?.quantity ?? n };
  },

  /** Списать монеты (покупка, оплата, штраф); с to — передать их другому. Сдачу pf2e разменивает сам. */
  "pay": async ({ scene, who, coins, to }) => {
    const actor = resolveActor(who, scene);
    const cost = Object.fromEntries(DENOMS.map((d) => [d, Math.max(0, Math.trunc(coins?.[d] ?? 0))]));
    if (!copperOf(cost)) throw new Error("Сумма должна быть больше нуля");
    const had = coinsOf(actor);
    if (copperOf(had) < copperOf(cost)) {
      throw new Error(`У «${actor.name}» не хватает денег: есть ${coinsText(had)}, нужно ${coinsText(cost)}`);
    }
    const target = to ? resolveActor(to, scene) : null;
    track(actor);
    if (target) track(target);
    const ok = await actor.inventory.removeCoins(cost, { byValue: true });
    if (!ok) throw new Error(`pf2e не смог списать ${coinsText(cost)} у «${actor.name}»`);
    if (target) await target.inventory.addCoins(cost);
    return { who: actor.name, paid: coinsText(cost), was: coinsText(had), now: coinsText(coinsOf(actor)), to: target?.name };
  },

  /**
   * Как носить предмет: в руках (1/2), надеть, при себе, убрать в контейнер, бросить.
   * invested — вложить/снять вложение (предметы с трейтом «вложение»).
   */
  "equip-item": async ({ scene, who, item, mode, hands, container, invested }) => {
    const actor = resolveActor(who, scene);
    const it = findItem(actor, item);
    track(actor);
    if (mode) {
      if (mode === "stowed") {
        const cont = container
          ? findItem(actor, container, { types: ["backpack"] })
          : actor.items.find((i) => i.type === "backpack" && i.id !== it.id);
        if (!cont) throw new Error(`У «${actor.name}» нет контейнера, куда убрать предмет`);
        if (cont.id === it.id) throw new Error("Нельзя убрать контейнер в самого себя");
        await it.update({ "system.containerId": cont.id, "system.equipped.carryType": "stowed", "system.equipped.handsHeld": 0, "system.equipped.inSlot": false });
      } else {
        const usageHands = Number(String(it.system?.usage?.value ?? "").match(/held-in-(\w+)/)?.[1] === "two" ? 2 : 1);
        const opts = {
          held: { carryType: "held", handsHeld: hands ?? usageHands, inSlot: false },
          worn: { carryType: "worn", handsHeld: 0, inSlot: true },
          carried: { carryType: "worn", handsHeld: 0, inSlot: false },
          dropped: { carryType: "dropped", handsHeld: 0, inSlot: false },
        }[mode];
        if (!opts) throw new Error(`Неизвестный режим «${mode}»`);
        if (typeof actor.changeCarryType === "function") await actor.changeCarryType(it, opts);
        else await it.update({ "system.containerId": null, "system.equipped.carryType": opts.carryType, "system.equipped.handsHeld": opts.handsHeld, "system.equipped.inSlot": opts.inSlot });
      }
    }
    if (invested !== undefined) {
      if (!it.system?.traits?.value?.includes("invested")) throw new Error(`«${it.name}» не требует вложения`);
      if (invested) {
        const limit = actor.inventory?.invested?.max ?? 10;
        const now = actor.items.filter((i) => i.system?.equipped?.invested).length;
        if (now >= limit && !it.system.equipped.invested) throw new Error(`У «${actor.name}» уже вложено ${now} из ${limit}`);
      }
      await it.update({ "system.equipped.invested": !!invested });
    }
    const fresh = actor.items.get(it.id) ?? it;
    return { who: actor.name, item: describeItem(fresh) };
  },

  /** Руны оружия или доспеха: усиление, разящая/прочная, руны свойств (заменить список, добавить, убрать). */
  "set-runes": async ({ scene, who, item, potency, striking, resilient, property, addProperty, removeProperty }) => {
    const actor = resolveActor(who, scene);
    const it = findItem(actor, item, { types: ["weapon", "armor"] });
    const kind = it.type;
    const table = kind === "armor" ? ARMOR_PROPERTY_RUNES : WEAPON_PROPERTY_RUNES;
    const resolveRune = (ref) => {
      const want = lc(ref);
      if (table[ref]) return ref;
      const entries = Object.keys(table).map((slug) => ({ slug, label: lc(runeLabel(kind, slug)) }));
      let hit = entries.filter((e) => lc(e.slug) === want || e.label === want);
      if (!hit.length) hit = entries.filter((e) => e.label.includes(want) || lc(e.slug).includes(want));
      if (hit.length === 1) return hit[0].slug;
      const shown = hit.length ? hit : [];
      throw new Error(hit.length
        ? `Руна «${ref}» неоднозначна: ${shown.slice(0, 10).map((e) => `${runeLabel(kind, e.slug)} (${e.slug})`).join(", ")}`
        : `Руна свойства «${ref}» для ${kind === "armor" ? "доспеха" : "оружия"} не найдена`);
    };
    if (kind === "weapon" && resilient !== undefined) throw new Error("«Прочная» (resilient) — руна доспеха; у оружия — striking");
    if (kind === "armor" && striking !== undefined) throw new Error("«Разящая» (striking) — руна оружия; у доспеха — resilient");

    const r = it.system.runes ?? {};
    let props = property ? property.map(resolveRune) : [...(r.property ?? [])];
    for (const p of addProperty ?? []) { const s = resolveRune(p); if (!props.includes(s)) props.push(s); }
    for (const p of removeProperty ?? []) { const s = resolveRune(p); props = props.filter((x) => x !== s); }
    const newPotency = potency ?? r.potency ?? 0;
    const warnings = [];
    if (props.length > newPotency) warnings.push(`Рун свойств (${props.length}) больше, чем усиление +${newPotency}: по правилам лишние не работают`);

    const upd = { "system.runes.property": props };
    if (potency !== undefined) upd["system.runes.potency"] = potency;
    if (kind === "weapon" && striking !== undefined) upd["system.runes.striking"] = striking;
    if (kind === "armor" && resilient !== undefined) upd["system.runes.resilient"] = resilient;
    track(actor);
    await it.update(upd);
    const fresh = actor.items.get(it.id) ?? it;
    return { who: actor.name, item: fresh.name, runes: runesText(fresh), warnings: warnings.length ? warnings : undefined };
  },
};
