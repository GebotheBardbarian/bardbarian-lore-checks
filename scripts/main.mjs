// Bardbarian's Lore Checks
// Usage: @LoreCheck[his dc=15 page=<page id or UUID>]{Label} or @LoreCheck[his dc=10,15 secret=<id>,<id>]{Label}

import { askGMs, isJournalLocked, isPageLocked, isUnreadable, lockEntries, playerHTML, restoreText, secretsHTML, unlockEntries } from "./lock.mjs";
import { onPhone, registerPhoneCards } from "./phone.mjs";

const MODULE = "bardbarian-lore-checks";
const PATTERN = /@LoreCheck\[(?<config>[^\]]+)](?:{(?<label>[^}]+)})?/gi;
const ADVANTAGE_TYPES = ["background", "class", "subclass", "race"];
const ICON = "fa-solid fa-book-open-reader";

const L = (key, data) => data ? game.i18n.format(`BBLORE.${key}`, data) : game.i18n.localize(`BBLORE.${key}`);
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const setting = key => game.settings.get(MODULE, key);
const isActiveGM = () => !!game.users.activeGM?.isSelf;
const OBSERVER = () => CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER;
const list = text => text ? String(text).split(",").map(s => s.trim()).filter(Boolean) : [];
const { DialogV2 } = foundry.applications.api;

const SWORD = '<div class="bardbarian bard-sword" aria-hidden="true"></div>';

Hooks.once("init", () => {
  const settings = { needCharacter: true, lockFailed: true, unlockLongRest: false, unlockLevelUp: false, privateRolls: false,
    chatCard: true, offerShare: false };
  for ( const [key, value] of Object.entries(settings) ) {
    game.settings.register(MODULE, key, {
      name: `BBLORE.Settings.${key}.Name`, hint: `BBLORE.Settings.${key}.Hint`,
      scope: "world", config: true, type: Boolean, default: value
    });
  }

  CONFIG.queries[`${MODULE}.record`] = (data, { user }) => handleRequest(data, user);
  CONFIG.queries[`${MODULE}.learned`] = (data, { user }) => writeInDiary(data, user);
  CONFIG.queries[`${MODULE}.unlockActor`] = (data, { user }) => onRestUnlock(data, user);

  CONFIG.TextEditor.enrichers.push({
    id: `${MODULE}.lore-check`, pattern: PATTERN, enricher: enrichLoreCheck, onRender: onRenderLoreCheck
  });

  CONFIG.ux.TextEditor = class LoreChecksTextEditor extends CONFIG.ux.TextEditor {
    static async enrichHTML(content, options={}) {
      const page = options.relativeTo;
      if ( isPageLocked(page) ) content = await restoreText(content, page);
      return super.enrichHTML(revealOwnSecrets(content, options), options);
    }
  };
});

Hooks.once("ready", () => {
  game.modules.get(MODULE).api = {
    openTracker: () => LoreTracker.open(), lockEntries, unlockEntries,
    needsCharacter: (user=game.user) => !!needsCharacter(user, actorOf(user))
  };
  registerPhoneCards({
    L, setting, observer: OBSERVER, knowsSecret, checkTries, isLocked, advantageSource, checkName, parseConfig, playerHTML,
    blindMode, passiveOf, mayRollForMore, needsCharacter, record: data => askGMs("record", data)
  });
});

const refreshTracker = foundry.utils.debounce(() => {
  const tracker = foundry.applications.instances.get("bb-lore-tracker");
  if ( tracker?.rendered ) tracker.render();
}, 100);
for ( const hook of ["createJournalEntryPage", "updateJournalEntryPage", "deleteJournalEntryPage"] ) {
  Hooks.on(hook, () => { if ( game.user.isGM ) refreshTracker(); });
}

Hooks.on("dnd5e.restCompleted", (actor, result, config) => {
  if ( (config?.type !== "long") || !setting("unlockLongRest") ) return;
  askGM("unlockActor", { actorUuid: actor.uuid });
});

function onClassItem(item) {
  if ( (item.type === "class") && item.actor && isActiveGM() && setting("unlockLevelUp") ) unlockActor(item.actor);
}
Hooks.on("createItem", onClassItem);
Hooks.on("updateItem", (item, changes) => { if ( "levels" in (changes.system ?? {}) ) onClassItem(item); });

function onCharacterChange() {
  if ( game.user.isGM ) return;
  const actor = playerActor();
  const unmade = needsCharacter(game.user, actor);
  for ( const group of document.querySelectorAll(".bb-lore-check.bb-lore-unmade") ) {
    if ( unmade ) {
      group.querySelector(".bb-lore-roll").dataset.tooltip = unmade;
      continue;
    }
    const { source, secrets, lorePage, skill, ability } = group.dataset;
    const page = fromUuidSync(source, { strict: false });
    const lore = list(secrets)[0] ?? lorePage?.split(".").at(-1);
    const locked = !!page?.getFlag && isLocked(checkTries(page, lore, skill ?? ability)[actor?.id]);
    group.classList.remove("bb-lore-unmade");
    group.classList.toggle("bb-locked", locked);
    group.querySelector(".bb-lore-roll").dataset.tooltip = L(locked ? "Tooltip.Locked" : "Tooltip.Roll");
  }
}
Hooks.on("updateUser", (user, changes) => { if ( user.isSelf && ("character" in changes) ) onCharacterChange(); });
for ( const hook of ["createItem", "deleteItem"] ) {
  Hooks.on(hook, item => { if ( item.actor && (item.actor === game.user.character) ) onCharacterChange(); });
}

// The unlock settings only matter while failed checks are locked.
Hooks.on("renderSettingsConfig", (app, html) => {
  const lock = html.querySelector(`input[name="${MODULE}.lockFailed"]`);
  if ( !lock ) return;
  const unlocks = ["unlockLongRest", "unlockLevelUp"].map(key => html.querySelector(`input[name="${MODULE}.${key}"]`));
  const sync = () => {
    for ( const input of unlocks ) {
      if ( !input ) continue;
      input.disabled = !lock.checked;
      input.closest(".form-group")?.classList.toggle("bb-lore-disabled", !lock.checked);
    }
  };
  lock.addEventListener("change", sync);
  sync();
});

Hooks.on("renderChatMessageHTML",(message, html) => {
  const button = html.querySelector("[data-bb-request]");
  if ( !button || !message.getFlag(MODULE, "request") ) return;
  button.addEventListener("click", event => {
    event.preventDefault();
    if ( !button.disabled ) rollFromCard(event, message, button);
  });
});

Hooks.on("renderChatMessageHTML", (message, html) => {
  const lore = message.getFlag(MODULE, "lore");
  const details = lore && html.querySelector("details.bb-lore-text");
  if ( !details ) return;
  details.addEventListener("toggle", async () => {
    if ( !details.open || details.dataset.loaded ) return;
    details.dataset.loaded = "true";
    const page = await fromUuid(lore.sourceUuid ?? "");
    const text = page ? await secretsHTML(page, lore.secrets ?? []) : L("Warn.Missing");
    const div = document.createElement("div");
    div.innerHTML = await CONFIG.ux.TextEditor.enrichHTML(text, page ? { relativeTo: page } : {});
    details.append(div);
    if ( div.querySelector(".bb-lore-locked") ) delete details.dataset.loaded;
    details.addEventListener("toggle", () => { if ( !details.open && !details.dataset.loaded ) div.remove(); }, { once: true });
  });
});

Hooks.on("getProseMirrorMenuItems", (menu, items) => {
  if ( !game.user.isGM ) return;
  let at = items.findIndex(i => i.action === "save");
  if ( at < 0 ) at = items.findIndex(i => i.action === "source-code");
  if ( at < 0 ) at = items.length;
  items.splice(at, 0, {
    action: "bb-lore-check",
    title: "BBLORE.Insert.Title",
    icon: `<i class="${ICON} fa-fw"></i>`,
    scope: menu.constructor._MENU_ITEM_SCOPES?.TEXT ?? "text",
    cmd: () => insertLoreCheck(menu)
  });
});

Hooks.on("renderJournalDirectory", (app, html) => {
  const actions = html.querySelector(".header-actions");
  if ( !game.user.isGM || !actions || actions.querySelector(".bb-lore-tracker-open") ) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "bb-lore-tracker-open";
  button.innerHTML = `<i class="${ICON}" inert></i> ${L("Tracker.Button")}`;
  button.addEventListener("click", () => LoreTracker.open());
  actions.append(button);
});

/* -------------------------------------------- */
/*  Parsing                                     */
/* -------------------------------------------- */

function lookupKey(type, value) {
  if ( !value ) return undefined;
  if ( value in CONFIG.DND5E[type] ) return value;
  const slug = String(value).slugify({ strict: true });
  const found = CONFIG.DND5E.enrichmentLookup[type][slug];
  return found ? (found.key ?? slug) : undefined;
}

function parseConfig(text) {
  const config = dnd5e.enrichers.parseCheckConfig(dnd5e.enrichers.parseConfig(text));
  config.skill = lookupKey("skills", config.skill[0]);
  config.ability = lookupKey("abilities", config.ability);
  config.hideDC = !!(config.hidedc || config.hideDC);
  config.dcs = list(config.dc).map(Number).filter(Number.isFinite);
  config.dc = config.dcs.length ? Math.min(...config.dcs) : undefined;
  config.page = config.page ? String(config.page) : undefined;
  config.secrets = list(config.secret);
  config.secret = config.secrets[0];
  config.adv = list(config.adv).map(s => s.slugify({ strict: true })).filter(Boolean);
  return config;
}

function isValid(config) {
  return !!(config.skill || config.ability) && Number.isFinite(config.dc) && !!(config.page || config.secret);
}

function tiersOf(config) {
  return config.secrets.map((id, i) => ({ id, dc: config.dcs[i] ?? config.dcs.at(-1) }));
}

function passedTiers(config, total) {
  return tiersOf(config).filter(t => total >= t.dc).map(t => t.id);
}

function checkName({ skill, ability }) {
  return skill ? CONFIG.DND5E.skills[skill]?.label : CONFIG.DND5E.abilities[ability]?.label;
}

function checkLabel(config, { player=!game.user.isGM }={}) {
  if ( config.hideDC && player ) return checkName(config);
  return L("Label", { check: checkName(config), dc: config.dc });
}

function readCheck(data) {
  return { skill: data.skill || null, ability: data.ability || null, dc: data.dc == null ? null : Number(data.dc),
    adv: Array.isArray(data.adv) ? data.adv : list(data.adv), hideDC: !!(data.hideDC ?? data.hideDc) };
}

/* -------------------------------------------- */
/*  Lookups                                     */
/* -------------------------------------------- */

function resolvePage(ref, relativeTo) {
  if ( !ref ) return null;
  if ( ref.includes(".") ) return fromUuidSync(ref, { relative: relativeTo, strict: false });
  const entry = relativeTo?.documentName === "JournalEntryPage" ? relativeTo.parent
    : relativeTo?.documentName === "JournalEntry" ? relativeTo : null;
  return entry?.pages.get(ref) ?? entry?.pages.getName(ref) ?? null;
}

function checksOn(page) {
  return [...(page?.text?.content ?? "").matchAll(PATTERN)]
    .map(m => ({ config: parseConfig(m.groups.config), label: m.groups.label && plainText(m.groups.label) }))
    .filter(({ config }) => isValid(config));
}

function plainText(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content.textContent;
}

function findCheck(source, { secret, pageUuid, skill, ability }) {
  return checksOn(source).find(({ config }) => {
    if ( ((config.skill ?? null) !== (skill ?? null)) || ((config.ability ?? null) !== (ability ?? null)) ) return false;
    if ( secret ) return config.secret === secret;
    return !!config.page && (resolvePage(config.page, source)?.uuid === pageUuid);
  }) ?? null;
}

function revealedSecrets(page) {
  return page?.getFlag?.(MODULE, "revealed") ?? {};
}

function knowsSecret(page, ids, user=game.user) {
  const revealed = revealedSecrets(page);
  return ids.some(id => (revealed[id] ?? []).includes(user.id));
}

function checkTries(source, lore, check) {
  return source.getFlag(MODULE, `attempts.${lore}.${check}`) ?? {};
}

function loreTries(source, lore) {
  return Object.entries(source.getFlag(MODULE, `attempts.${lore}`) ?? {}).flatMap(([check, tries]) =>
    Object.entries(tries ?? {}).filter(([, t]) => t).map(([actorId, t]) => ({ ...t, path: `attempts.${lore}.${check}.${actorId}` })));
}

function passiveOf(source, lore, actorId) {
  return source.getFlag(MODULE, `passive.${lore}.${actorId}`) ?? null;
}

function mayRollForMore(source, secrets, { skill, ability }, actor, user=game.user) {
  const lore = secrets[0];
  if ( (secrets.length < 2) || !actor || !passiveOf(source, lore, actor.id) ) return false;
  if ( secrets.every(id => knowsSecret(source, [id], user)) ) return false;
  if ( loreTries(source, lore).some(t => t.success && t.path.endsWith(`.${actor.id}`)) ) return false;
  return !isLocked(checkTries(source, lore, skill ?? ability)[actor.id]);
}

function isLocked(entry) {
  return !!entry && !entry.success && setting("lockFailed");
}

function knownUsers({ source, lorePage, secrets=[] }) {
  const players = game.users.filter(u => !u.isGM);
  if ( secrets.length ) return players.filter(u => knowsSecret(source, secrets, u));
  return lorePage ? players.filter(u => lorePage.testUserPermission(u, OBSERVER())) : [];
}

function knowsAll({ source, lorePage, secrets=[] }, user) {
  return secrets.length ? secrets.every(id => knowsSecret(source, [id], user)) : lorePage.testUserPermission(user, OBSERVER());
}

function knownName(user, tries=[]) {
  return tries.find(t => t.success && (t.userId === user.id))?.name ?? user.character?.name ?? user.name;
}

function partyUsers() {
  return game.users.filter(u => !u.isGM && u.character);
}

function playerActor() {
  return game.user.character ?? canvas?.tokens?.controlled.find(t => t.actor?.isOwner)?.actor ?? null;
}

const actorOf = user => user.isSelf ? playerActor() : user.character;

const CHARACTER_PARTS = { class: "Unmade.Class", race: "Unmade.Species", background: "Unmade.Background" };

function needsCharacter(user, actor) {
  if ( user.isGM || !setting("needCharacter") ) return "";
  if ( actor?.type !== "character" ) return L("Unmade.None");
  const missing = Object.entries(CHARACTER_PARTS).filter(([type]) => !actor.items.some(i => i.type === type)).map(([, key]) => L(key));
  if ( missing.length && (actor !== user.character) ) return L("Unmade.None");
  return missing.length ? L("Unmade.Missing", { list: game.i18n.getListFormatter().format(missing) }) : "";
}

function playersCanSee(page) {
  let level = page.ownership.default;
  if ( level === CONST.DOCUMENT_OWNERSHIP_LEVELS.INHERIT ) level = page.parent.ownership.default;
  return level >= OBSERVER();
}

function advantageSource(actor, adv) {
  if ( !actor || !adv?.length ) return null;
  return actor.items.find(i => ADVANTAGE_TYPES.includes(i.type)
    && (adv.includes(i.system.identifier) || adv.includes(i.name.slugify({ strict: true })))) ?? null;
}

function openPage(page) {
  const entry = page.parent;
  if ( !entry.visible && page.testUserPermission(game.user, OBSERVER()) ) entry._temporaryObserver = true;
  entry.sheet.render({ force: true, pageId: page.id });
}

/* -------------------------------------------- */
/*  Granting and hiding lore                    */
/* -------------------------------------------- */

const turns = new Map();

function inTurn(page, change) {
  const turn = (turns.get(page.uuid) ?? Promise.resolve()).then(change);
  const settled = turn.catch(() => {}).then(() => {
    if ( turns.get(page.uuid) === settled ) turns.delete(page.uuid);
  });
  turns.set(page.uuid, settled);
  return turn;
}

function updateRevealed(source, secrets, change) {
  return inTurn(source, async () => {
    const revealed = revealedSecrets(source);
    const update = {};
    for ( const id of secrets ) {
      const current = revealed[id] ?? [];
      const ids = change(current);
      if ( ids.length !== current.length ) update[`flags.${MODULE}.revealed.${id}`] = ids;
    }
    if ( !foundry.utils.isEmpty(update) ) await source.update(update);
  });
}

async function grant({ source, lorePage, secrets=[] }, users) {
  const ids = users.map(u => u.id);
  if ( secrets.length ) return updateRevealed(source, secrets, current => [...new Set([...current, ...ids])]);
  return inTurn(lorePage, async () => {
    const update = {};
    for ( const id of ids ) {
      if ( (lorePage.ownership[id] ?? -Infinity) < OBSERVER() ) update[`ownership.${id}`] = OBSERVER();
    }
    if ( !foundry.utils.isEmpty(update) ) await lorePage.update(update);
  });
}

async function share(lore, users) {
  const learners = users.filter(u => !knowsAll(lore, u));
  const phones = onPhone(learners);
  await grant(lore, users);
  tellDiaries(lore, learners.map(u => u.character), L("Diary.Shared"));
  if ( phones.length ) await postChatCard(phones[0].character, lore, phones, { shared: true });
}

async function hide({ source, lorePage, secrets=[] }, user) {
  if ( secrets.length ) return updateRevealed(source, secrets, current => current.filter(id => id !== user.id));
  return inTurn(lorePage, async () => {
    const ownership = { ...lorePage.ownership };
    delete ownership[user.id];
    await lorePage.update({ ownership }, { diff: false, recursive: false });
  });
}

/* -------------------------------------------- */
/*  Sound Check's session diary                 */
/* -------------------------------------------- */

const SOUND_CHECK = "bardbarians-sound-check";

function tellDiaries({ source, lorePage, label }, actors, cause) {
  if ( !actors.length || !game.modules.get(SOUND_CHECK)?.active ) return;
  const page = lorePage?.name ?? source.name;
  const text = L("Diary.Learned", { lore: label ? `${label} (${page})` : page });
  const lines = actors.map(a => ({ id: foundry.utils.randomID(), ref: a.uuid, who: a.name, text, cause, heading: L("Diary.Heading") }));
  for ( const gm of game.users.filter(u => u.isGM && u.active) ) {
    gm.query(`${MODULE}.learned`, { lines }).catch(err => console.warn(`${MODULE} | ${gm.name}'s diary couldn't be reached:`, err));
  }
}

function writeInDiary({ lines }, user) {
  if ( !user?.isGM || !game.user.isGM ) return;
  for ( const line of lines ) game.modules.get(SOUND_CHECK)?.api?.addLine?.(line);
}

function confirmShare(content, icon="fa-solid fa-users") {
  return DialogV2.confirm({
    classes: ["bardbarian"],
    window: { title: L("ShareDialog.Title"), icon },
    content: `<p>${content}</p>`,
    yes: { label: L("ShareDialog.Yes"), icon: "fa-solid fa-users" },
    no: { label: L("ShareDialog.No") },
    rejectClose: false
  });
}

/* -------------------------------------------- */
/*  Rendering                                   */
/* -------------------------------------------- */

function revealOwnSecrets(content, options) {
  const page = options.relativeTo;
  if ( !content || (page?.documentName !== "JournalEntryPage") || !String(content).includes("@LoreCheck") ) return content;
  const blocks = new Map();
  for ( const m of String(content).matchAll(PATTERN) ) {
    const config = parseConfig(m.groups.config);
    for ( const tier of tiersOf(config) ) {
      const block = blocks.get(tier.id) ?? { labels: new Set(), lore: config.secret };
      block.labels.add(L("Label", { check: checkName(config), dc: tier.dc }));
      blocks.set(tier.id, block);
    }
  }
  if ( !blocks.size ) return content;
  const revealed = options.secrets ? {} : revealedSecrets(page);

  const template = document.createElement("template");
  template.innerHTML = String(content);
  const or = game.i18n.getListFormatter({ type: "disjunction" });
  for ( const [id, { labels, lore }] of blocks ) {
    const section = template.content.querySelector(`section.secret#${CSS.escape(id)}`);
    if ( !section ) continue;
    section.classList.add("bb-lore-block");
    section.insertAdjacentHTML("afterbegin", SWORD);
    section.dataset.loreCheck = L("LoreTag", { label: or.format([...labels]) });
    if ( game.user.isGM ) {
      const tries = loreTries(page, lore);
      const known = knownUsers({ source: page, secrets: [id] }).map(u => knownName(u, tries));
      section.dataset.loreKnown = known.length
        ? L("KnownBy", { list: game.i18n.getListFormatter().format(known) }) : L("KnownByNone");
    }
    if ( (revealed[id] ?? []).includes(game.user.id) ) section.classList.add("revealed", "bb-lore-recalled");
  }
  return template.innerHTML;
}

function iconLink(className, action, icon, tooltip, text) {
  const a = document.createElement("a");
  a.className = className;
  a.dataset.bbAction = action;
  if ( tooltip ) a.dataset.tooltip = tooltip;
  a.innerHTML = `<i class="${icon}" inert></i>`;
  if ( text ) a.append(text);
  else a.setAttribute("aria-label", tooltip);
  return a;
}

async function enrichLoreCheck(match, options) {
  const config = parseConfig(match.groups.config);
  const source = options.relativeTo;
  if ( !isValid(config) || (source?.documentName !== "JournalEntryPage") ) {
    console.warn(`${MODULE} | Could not build a lore check from "${match[0]}".`);
    return null;
  }

  const lorePage = config.secret ? null : resolvePage(config.page, source);
  const key = config.secret ?? lorePage?.id;
  const check = config.skill ?? config.ability;

  const group = document.createElement("span");
  group.classList.add("roll-link-group", "bb-lore-check", "bardbarian");
  Object.assign(group.dataset, { source: source.uuid, dc: config.dc, [config.skill ? "skill" : "ability"]: check });
  if ( config.secret ) group.dataset.secrets = config.secrets.join(",");
  else if ( lorePage ) group.dataset.lorePage = lorePage.uuid;
  if ( config.adv.length ) group.dataset.adv = config.adv.join(",");
  if ( config.hideDC ) group.dataset.hideDc = "true";

  const link = iconLink("roll-link bb-lore-roll", "roll", ICON, null, match.groups.label ?? checkLabel(config));
  group.append(link);

  if ( !key ) {
    group.classList.add("bb-missing");
    link.dataset.tooltip = L("Warn.Missing");
    return group;
  }

  const tries = checkTries(source, key, check);

  if ( game.user.isGM ) {
    const notes = [L("Tooltip.RollGM")];
    if ( config.secrets.length > 1 ) notes.push(L("Tooltip.Tiers", { dcs: config.dcs.join(", ") }));
    if ( config.adv.length ) {
      const names = config.adv.map(id => id.replace(/-/g, " ").titleCase());
      notes.push(L("Tooltip.AdvFor", { list: game.i18n.getListFormatter({ type: "disjunction" }).format(names) }));
    }
    if ( config.hideDC ) notes.push(L("Tooltip.DCHidden"));
    link.dataset.tooltip = notes.join(" ");

    group.append(iconLink("bb-lore-gm", "post", "fa-solid fa-comment-dots", L("Tooltip.Post")));
    group.append(iconLink("bb-lore-gm", "passive", "fa-solid fa-brain", L("Tooltip.Passive")));
    if ( lorePage ) group.append(iconLink("bb-lore-gm", "open", "fa-solid fa-eye", L("Tooltip.Open")));
    group.append(iconLink("bb-lore-gm", "share", "fa-solid fa-users", L("Tooltip.Share")));
    if ( lorePage && playersCanSee(lorePage) ) {
      const warn = document.createElement("i");
      warn.className = "fa-solid fa-triangle-exclamation bb-lore-warn";
      warn.dataset.tooltip = L("Tooltip.Visible");
      group.append(warn);
    }

    const allTries = loreTries(source, key);
    const passives = Object.values(source.getFlag(MODULE, `passive.${key}`) ?? {});
    for ( const user of knownUsers({ source, lorePage, secrets: config.secrets }) ) {
      const passed = allTries.find(t => t.success && (t.userId === user.id));
      const passive = passives.find(p => p?.userIds.includes(user.id));
      const name = passed ? passed.name : passive?.name ?? knownName(user);
      let tooltip = L("Tooltip.KnownShared", { name });
      if ( passed ) tooltip = L("Tooltip.KnownPassed", { name, check: passed.check ?? checkName(config), total: passed.total });
      else if ( passive ) tooltip = L("Tooltip.KnownPassive", { name, check: passive.check, total: passive.total });
      const chip = iconLink("bb-lore-try bb-pass", "hide", "fa-solid fa-eye", tooltip, name);
      chip.dataset.userId = user.id;
      group.append(chip);
    }
    for ( const [actorId, t] of Object.entries(tries) ) {
      if ( t.success ) continue;
      const tooltip = L("Tooltip.Unlock", { name: t.name, check: t.check ?? checkName(config), total: t.total });
      const chip = iconLink("bb-lore-try bb-fail", "unlock", "fa-solid fa-lock", tooltip, t.name);
      Object.assign(chip.dataset, { actorId, check });
      group.append(chip);
    }
    return group;
  }

  const actor = playerActor();
  const known = lorePage ? lorePage.testUserPermission(game.user, OBSERVER()) : knowsSecret(source, config.secrets);
  const more = known && mayRollForMore(source, config.secrets, config, actor);
  const unmade = needsCharacter(game.user, actor);
  if ( known && !more ) {
    group.classList.add("bb-known");
    link.dataset.tooltip = L(lorePage ? "Tooltip.Known" : "Tooltip.KnownSecret");
  } else if ( unmade ) {
    group.classList.add("bb-locked", "bb-lore-unmade");
    link.dataset.tooltip = unmade;
  } else if ( actor && isLocked(tries[actor.id]) ) {
    group.classList.add("bb-locked");
    link.dataset.tooltip = L("Tooltip.Locked");
  } else {
    const adv = advantageSource(actor, config.adv);
    const roll = L(more ? "Tooltip.RollMore" : "Tooltip.Roll");
    link.dataset.tooltip = adv ? `${roll} ${L("Phone.Advantage", { source: adv.name })}` : roll;
  }
  return group;
}

function onRenderLoreCheck(element) {
  for ( const button of element.querySelectorAll("[data-bb-action]") ) {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      onAction(event, button.closest(".bb-lore-check"), button);
    });
  }
}

/* -------------------------------------------- */
/*  Actions                                     */
/* -------------------------------------------- */

async function onAction(event, group, button) {
  const source = await fromUuid(group.dataset.source);
  const secrets = list(group.dataset.secrets);
  const lorePage = group.dataset.lorePage ? await fromUuid(group.dataset.lorePage) : null;
  if ( !source || (!lorePage && !secrets.length) ) return ui.notifications.warn(L("Warn.Missing"));
  const lore = { source, lorePage, secrets };
  const key = secrets[0] ?? lorePage.id;

  switch ( button.dataset.bbAction ) {
    case "open": return openPage(lorePage);
    case "post": return postRequest(group, lore);
    case "passive": return checkPassives(readCheck(group.dataset), lore);
    case "share": {
      if ( !await confirmShare(L("ShareDialog.Manual")) ) return;
      const party = partyUsers();
      if ( !party.length ) return ui.notifications.warn(L("Warn.NoParty"));
      await share(lore, party);
      return ui.notifications.info(L("Notify.Shared"));
    }
    case "hide": {
      const user = game.users.get(button.dataset.userId);
      if ( !user ) return;
      const tries = loreTries(source, key);
      const name = knownName(user, tries);
      await hide(lore, user);
      for ( const t of tries ) {
        if ( t.success && (t.userId === user.id) ) await source.unsetFlag(MODULE, t.path);
      }
      for ( const [actorId, p] of Object.entries(source.getFlag(MODULE, `passive.${key}`) ?? {}) ) {
        if ( p?.userIds.includes(user.id) ) await source.unsetFlag(MODULE, `passive.${key}.${actorId}`);
      }
      if ( lorePage?.testUserPermission(user, OBSERVER()) ) ui.notifications.warn(L("Warn.StillVisible", { name }));
      else ui.notifications.info(L("Notify.Hidden", { name }));
      return;
    }
    case "unlock": {
      const path = `attempts.${key}.${button.dataset.check}.${button.dataset.actorId}`;
      const name = source.getFlag(MODULE, path)?.name ?? button.textContent;
      await source.unsetFlag(MODULE, path);
      return ui.notifications.info(L("Notify.Unlocked", { name }));
    }
    case "roll": {
      if ( button.disabled ) return;
      button.disabled = true;
      const root = group.closest(".journal-entry-page, .application") ?? document;
      try { return await rollCheck(event, readCheck(group.dataset), { ...lore, root }); }
      finally { button.disabled = false; }
    }
  }
}

function blindMode() {
  return ("blind" in (CONFIG.ChatMessage.modes ?? {})) ? "blind" : CONST.DICE_ROLL_MODES.BLIND;
}

async function rollCheck(event, check, { source, lorePage, secrets, root=document, messageId=null }) {
  const more = !game.user.isGM && mayRollForMore(source, secrets, check, playerActor());
  if ( !game.user.isGM && !more ) {
    if ( lorePage?.testUserPermission(game.user, OBSERVER()) ) return openPage(lorePage);
    if ( secrets.length && knowsSecret(source, secrets) ) {
      const block = secrets.map(id => root.querySelector(`section.secret.revealed#${CSS.escape(id)}`)).find(s => s);
      if ( block ) return block.scrollIntoView({ behavior: "smooth", block: "center" });
      return ui.notifications.info(L("Notify.Known"));
    }
  }
  if ( !game.users.activeGM ) return ui.notifications.warn(L("Warn.NoGM"));

  let actors;
  if ( game.user.isGM ) {
    actors = [...new Set(canvas?.tokens?.controlled.map(t => t.actor).filter(a => a) ?? [])];
    if ( !actors.length ) return ui.notifications.warn(L("Warn.NoToken"));
  } else {
    const actor = playerActor();
    const unmade = needsCharacter(game.user, actor);
    if ( unmade ) return ui.notifications.info(unmade);
    if ( !actor ) return ui.notifications.warn(L("Warn.NoActor"));
    actors = [actor];
  }

  const { skill, ability, dc, adv, hideDC } = check;
  const tries = checkTries(source, secrets[0] ?? lorePage.id, skill ?? ability);
  const message = setting("privateRolls") ? { rollMode: blindMode() } : {};
  for ( const actor of actors ) {
    if ( isLocked(tries[actor.id]) ) {
      ui.notifications.warn(game.user.isGM ? L("Warn.Locked", { name: actor.name }) : L("Tooltip.Locked"));
      continue;
    }
    const config = { event };
    if ( !hideDC ) config.target = dc;
    if ( advantageSource(actor, adv) ) config.advantage = true;
    const rolls = skill
      ? await actor.rollSkill({ ...config, skill }, {}, message)
      : await actor.rollAbilityCheck({ ...config, ability }, {}, message);
    const roll = rolls?.[0];
    if ( !roll ) continue;

    const answer = await askGM("record", {
      actorUuid: actor.uuid, sourceUuid: source.uuid, pageUuid: lorePage?.uuid ?? null,
      secret: secrets[0] ?? null, skill, ability, total: roll.total, messageId
    });
    if ( !answer?.recorded ) {
      if ( !answer?.noKey ) ui.notifications.warn(L(game.user.isGM ? "Warn.NotSaved" : "Phone.NotSaved"));
      continue;
    }
    const { success, nothingNew=false } = answer;
    let note;
    if ( game.user.isGM ) note = success ? "Notify.Pass" : "Notify.Fail";
    else if ( more && (!success || nothingNew) ) note = "Notify.YouFailMore";
    else if ( !success ) note = "Notify.YouFail";
    else note = messageId ? "Notify.YouPassChat" : lorePage ? "Notify.YouPassPage" : "Notify.YouPassSecret";
    ui.notifications.info(L(note, { name: actor.name }));
  }
}

/* -------------------------------------------- */
/*  GM side                                     */
/* -------------------------------------------- */

async function askGM(name, data) {
  const answer = await askGMs(name, data);
  if ( answer?.noKey ) ui.notifications.warn(L(game.user.isGM ? "Lock.NoKeyHere" : "Lock.AskGM"));
  return answer;
}

async function handleRequest(data, user) {
  if ( user?.isGM && data.userId ) user = game.users.get(data.userId);
  const actor = await fromUuid(data.actorUuid ?? "");
  const source = await fromUuid(data.sourceUuid ?? "");
  const lorePage = data.pageUuid ? await fromUuid(data.pageUuid) : null;
  if ( !user || !(actor instanceof Actor) || (source?.documentName !== "JournalEntryPage") ) return;
  if ( (!lorePage && !data.secret) || !actor.testUserPermission(user, "OWNER") ) return;
  if ( !source.testUserPermission(user, OBSERVER()) && !postedFor(data, source) ) return;
  if ( needsCharacter(user, actor) ) return;
  if ( isUnreadable(source) ) return { noKey: true };
  const found = findCheck(source, { secret: data.secret, pageUuid: lorePage?.uuid, skill: data.skill, ability: data.ability });
  const total = Number(data.total);
  if ( !found || !Number.isFinite(total) ) return;
  const { config } = found;
  const success = total >= config.dc;

  const path = `attempts.${config.secret ?? lorePage.id}.${config.skill ?? config.ability}.${actor.id}`;
  const previous = source.getFlag(MODULE, path);
  if ( isLocked(previous) ) return;
  if ( !previous?.success || (total > previous.total) ) {
    await source.setFlag(MODULE, path, {
      name: actor.name, check: checkName(config), success, total, userId: user.id, time: Date.now()
    });
  }
  if ( !success ) return { recorded: true, success };

  const users = new Set(game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER")));
  if ( !user.isGM ) users.add(user);
  const lore = { source, lorePage, secrets: passedTiers(config, total), label: found.label };
  const isNew = [...users].some(u => !knowsAll(lore, u));
  if ( users.size && !isNew && passiveOf(source, config.secret ?? lorePage.id, actor.id) ) {
    return { recorded: true, success, nothingNew: true };
  }
  await grant(lore, [...users]);
  if ( isNew ) tellDiaries(lore, [actor], L("Diary.Rolled", { check: checkName(config), total }));
  if ( users.size && (setting("chatCard") || data.messageId) ) await postChatCard(actor, lore, [...users]);

  if ( setting("offerShare") ) offerShare(found, lore, actor, total);
  return { recorded: true, success };
}

function postedFor(data, source) {
  const message = game.messages.get(data.messageId ?? "");
  const request = message?.author?.isGM ? message.getFlag(MODULE, "request") : null;
  if ( request?.sourceUuid !== source.uuid ) return false;
  return ((request.skill ?? null) === (data.skill ?? null)) && ((request.ability ?? null) === (data.ability ?? null))
    && ((request.secrets?.[0] ?? null) === data.secret) && (request.pageUuid === data.pageUuid);
}

async function onRestUnlock(data, user) {
  if ( !setting("unlockLongRest") ) return;
  const actor = await fromUuid(data?.actorUuid ?? "");
  if ( user && (actor instanceof Actor) && actor.testUserPermission(user, "OWNER") ) await unlockActor(actor);
}

async function unlockActor(actor) {
  let count = 0;
  for ( const page of game.journal.contents.flatMap(e => e.pages.contents) ) {
    for ( const [lore, checks] of Object.entries(page.getFlag(MODULE, "attempts") ?? {}) ) {
      for ( const [check, tries] of Object.entries(checks ?? {}) ) {
        const t = tries?.[actor.id];
        if ( !t || t.success ) continue;
        await page.unsetFlag(MODULE, `attempts.${lore}.${check}.${actor.id}`);
        count++;
      }
    }
  }
  if ( count ) ui.notifications.info(L("Notify.Unlocked", { name: actor.name }));
}

/* -------------------------------------------- */
/*  Passive checks                              */
/* -------------------------------------------- */

function passiveScore(actor, { skill, ability, adv }) {
  const data = skill ? actor.system.skills?.[skill] : actor.system.abilities?.[ability];
  if ( !data ) return null;
  const { base=10, modifier=5 } = CONFIG.DND5E.skillPassive ?? {};
  let score = skill ? data.passive : base + (data.check?.value ?? data.mod);
  const mode = (skill ? data.roll : data.check?.roll)?.mode ?? 0;
  if ( !skill ) score += mode * modifier;
  if ( (mode <= 0) && advantageSource(actor, adv) ) score += modifier;
  return Number.isFinite(score) ? score : null;
}

async function checkPassives(check, { source, lorePage, secrets }) {
  if ( isUnreadable(source) ) return ui.notifications.warn(L("Lock.NoKeyHere"));
  const found = findCheck(source, { secret: secrets[0], pageUuid: lorePage?.uuid, skill: check.skill, ability: check.ability });
  if ( !found ) return ui.notifications.warn(L("Warn.Missing"));
  const { config, label } = found;
  const lore = { source, lorePage, secrets: passedTiers(config, config.dc), label };
  const key = config.secret ?? lorePage.id;
  const tries = checkTries(source, key, config.skill ?? config.ability);
  const party = [...new Set(partyUsers().map(u => u.character))];
  if ( !party.length ) return ui.notifications.warn(L("Warn.NoParty"));

  const rows = party.map(actor => {
    const score = passiveScore(actor, config);
    const users = game.users.filter(u => !u.isGM && ((u.character === actor) || actor.testUserPermission(u, "OWNER")));
    const knows = users.every(u => knowsAll(lore, u));
    const failed = !!tries[actor.id] && !tries[actor.id].success;
    const meets = (score !== null) && (score >= config.dc);
    const unmade = needsCharacter(users[0] ?? game.user, actor);
    const note = knows ? L("Passive.Knows") : failed ? L("Passive.Failed", { total: tries[actor.id].total }) : unmade ? L("Passive.Unmade") : "";
    return { actor, score, users, knows, note, ticked: meets && !knows && !failed && !unmade };
  });
  const picked = await DialogV2.prompt({
    classes: ["bardbarian", "bb-lore-passive"],
    window: { title: L("Passive.Title"), icon: "fa-solid fa-brain" },
    position: { width: 420 },
    content: `<p><strong>${esc(checkLabel(config))}</strong></p>
      ${rows.map(({ actor, score, knows, note, ticked }) => `<label class="bb-lore-passive-row">
        <input type="checkbox" name="actor" value="${actor.id}"${ticked ? " checked" : ""}${knows ? " disabled" : ""}>
        <span>${esc(actor.name)}${note ? ` <span class="bb-lore-sub">${esc(note)}</span>` : ""}</span>
        <strong>${score ?? "&mdash;"}</strong>
      </label>`).join("")}
      <p class="hint">${L((config.secrets.length > lore.secrets.length) ? "Passive.HintTiers" : "Passive.Hint", { dc: config.dc })}</p>`,
    ok: {
      label: L("Passive.Reveal"), icon: "fa-solid fa-eye",
      callback: (event, button) => Array.from(button.form.querySelectorAll('input[name="actor"]:checked'), i => i.value)
    },
    rejectClose: false
  });
  const learners = rows.filter(r => picked?.includes(r.actor.id));
  if ( !learners.length ) return;

  for ( const { actor, score, users } of learners ) {
    await source.setFlag(MODULE, `passive.${key}.${actor.id}`, {
      name: actor.name, check: checkName(config), total: score, userIds: users.map(u => u.id)
    });
    const told = (setting("chatCard") ? users : onPhone(users)).filter(u => !knowsAll(lore, u));
    await grant(lore, users);
    if ( told.length ) await postChatCard(actor, lore, told);
    tellDiaries(lore, [actor], L("Diary.Passive", { check: checkName(config), total: score }));
  }
  const names = game.i18n.getListFormatter().format(learners.map(r => r.actor.name));
  ui.notifications.info(L("Notify.Passive", { list: names }));
}

async function offerShare({ config, label }, { source, lorePage }, actor, total) {
  if ( !partyUsers().length ) return;
  const body = L("ShareDialog.Body", {
    name: esc(actor.name), check: esc(label ?? checkLabel(config)), topic: esc(lorePage?.name ?? source.name)
  });
  if ( !await confirmShare(body, ICON) ) return;
  await share({ source, lorePage, secrets: passedTiers(config, total), label }, partyUsers());
  ui.notifications.info(L("Notify.Shared"));
}

/* -------------------------------------------- */
/*  Chat                                        */
/* -------------------------------------------- */

async function postChatCard(actor, { source, lorePage, secrets=[] }, users, { shared=false }={}) {
  const target = lorePage ?? source;
  const canOpen = users.every(u => target.testUserPermission(u, OBSERVER()));
  const link = canOpen ? `<p>@UUID[${target.uuid}]{${esc(target.name).replace(/[{}]/g, "")}}</p>` : "";
  const locked = !!secrets.length && isPageLocked(source);
  const html = document.createElement("template");
  html.innerHTML = secrets.length && !locked ? (source.text?.content ?? "") : "";
  const text = secrets.map(id => html.content.querySelector(`section.secret#${CSS.escape(id)}`)?.innerHTML ?? "").join("");
  const details = (text || locked) ? `<details class="bb-lore-text"><summary>${L("Chat.ShowLore")}</summary>${text}</details>` : "";
  await ChatMessage.implementation.create({
    content: `<div class="bardbarian bb-lore-card">
      <p class="bb-lore-card-title"><i class="${ICON}" inert></i> ${L(shared ? "Chat.Shared" : "Chat.Recalled")}</p>
      ${SWORD}
      ${link}${details}
    </div>`,
    speaker: ChatMessage.implementation.getSpeaker({ actor }),
    whisper: users.map(u => u.id),
    flags: { [MODULE]: {
      recalled: { sourceUuid: source.uuid, pageUuid: lorePage?.uuid ?? null, secrets, shared },
      ...(locked ? { lore: { sourceUuid: source.uuid, secrets } } : {})
    } }
  });
}

async function postRequest(group, { source, lorePage, secrets }) {
  const check = readCheck(group.dataset);
  const label = group.querySelector(".bb-lore-roll")?.textContent.trim() || checkLabel(check);
  const shown = check.hideDC && (label === checkLabel(check, { player: false })) ? checkName(check) : label;
  const prompt = await DialogV2.prompt({
    classes: ["bardbarian"],
    window: { title: L("PostDialog.Title"), icon: "fa-solid fa-comment-dots" },
    content: `<div class="form-group">
        <label>${L("PostDialog.Prompt")}</label>
        <input type="text" name="prompt" placeholder="${esc(L("PostDialog.PromptHint"))}" autofocus>
      </div>`,
    ok: {
      label: L("PostDialog.Post"),
      icon: "fa-solid fa-comment-dots",
      callback: (event, button) => button.form.elements.prompt.value.trim()
    },
    rejectClose: false
  });
  if ( prompt == null ) return;
  await ChatMessage.implementation.create({
    content: `<div class="bardbarian bb-lore-card bb-lore-request">
      <p class="bb-lore-card-title"><i class="${ICON}" inert></i> <strong>${esc(shown)}</strong></p>
      ${SWORD}
      ${prompt ? `<p class="bb-lore-request-prompt">${esc(prompt)}</p>` : ""}
      <button type="button" class="bard-main" data-bb-request><i class="fa-solid fa-dice-d20" inert></i> ${L("PostDialog.Roll", { check: esc(checkName(check)) })}</button>
    </div>`,
    speaker: ChatMessage.implementation.getSpeaker({ user: game.user }),
    flags: { [MODULE]: { request: { ...check, dc: check.hideDC ? null : check.dc, label: shown, prompt, sourceUuid: source.uuid, pageUuid: lorePage?.uuid ?? null, secrets } } }
  });
}

async function rollFromCard(event, message, button) {
  const request = message.getFlag(MODULE, "request");
  if ( !message.author?.isGM || !request ) return;
  const source = await fromUuid(request.sourceUuid ?? "");
  const lorePage = request.pageUuid ? await fromUuid(request.pageUuid) : null;
  const secrets = request.secrets ?? [];
  if ( !source || (!lorePage && !secrets.length) ) return ui.notifications.warn(L("Warn.Missing"));
  button.disabled = true;
  try { await rollCheck(event, readCheck(request), { source, lorePage, secrets, messageId: message.id }); }
  finally { button.disabled = false; }
}

/* -------------------------------------------- */
/*  Lore Tracker                                */
/* -------------------------------------------- */

class LoreTracker extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "bb-lore-tracker",
    classes: ["bardbarian", "bb-lore-tracker"],
    window: { title: "BBLORE.Tracker.Title", icon: ICON, resizable: true },
    position: { width: 720, height: 600 },
    actions: {
      reuse: async (event, target) => {
        const page = await fromUuid(target.dataset.uuid);
        const check = page && checksOn(page)[target.dataset.index];
        if ( check ) await reuseCheck(page, check);
      },
      openPage: async (event, target) => {
        const page = await fromUuid(target.dataset.uuid);
        if ( page ) openPage(page);
      },
      refresh: function() { this.render(); }
    }
  };

  static open() {
    const existing = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    return (existing ?? new this()).render({ force: true });
  }

  showing = "all";

  static FILTERS = {
    all: () => true,
    unknown: row => !!row.lore && !row.known.length,
    failed: row => row.stillFailed
  };

  static collect(show="all") {
    const byName = (a, b) => a.name.localeCompare(b.name);
    return game.journal.contents.sort(byName).map(entry => {
      const rows = entry.pages.contents.sort((a, b) => a.sort - b.sort).flatMap(page => checksOn(page).map(({ config, label }, index) => {
        const lorePage = config.secret ? null : resolvePage(config.page, page);
        const lore = config.secret ?? lorePage?.id;
        const tries = lore ? loreTries(page, lore) : [];
        const knowers = knownUsers({ source: page, lorePage, secrets: config.secrets });
        const failures = Object.values(lore ? checkTries(page, lore, config.skill ?? config.ability) : {}).filter(t => t && !t.success);
        return {
          page, index, lore,
          label: label ?? checkLabel(config),
          dcs: config.dcs.join(", "),
          loreName: config.secret ? L("Tracker.SecretLore", { count: config.secrets.length }) : (lorePage?.name ?? L("Tracker.Missing")),
          known: knowers.map(u => knownName(u, tries)),
          failed: failures.map(t => t.name),
          stillFailed: failures.some(t => !knowers.some(u => u.id === t.userId))
        };
      })).filter(LoreTracker.FILTERS[show]);
      return { entry, rows };
    }).filter(j => j.rows.length);
  }

  async _renderHTML() {
    const journals = LoreTracker.collect(this.showing);
    if ( !journals.length && (this.showing === "all") ) return `<p class="bb-lore-empty">${L("Tracker.Empty")}</p>`;
    const names = n => n.length ? esc(game.i18n.getListFormatter().format(n)) : "&mdash;";
    const sections = journals.map(({ entry, rows }) => `
      <section>
        <h3>${esc(entry.name)}</h3>
        <table>
          <thead><tr>
            <th>${L("Tracker.Check")}</th><th>${L("Tracker.DC")}</th><th>${L("Tracker.Lore")}</th>
            <th>${L("Tracker.Known")}</th><th>${L("Tracker.Failed")}</th><th></th>
          </tr></thead>
          <tbody>${rows.map(r => `<tr>
            <td><a data-action="openPage" data-uuid="${r.page.uuid}" data-tooltip="${esc(r.page.name)}">${esc(r.label)}</a>
              <span class="bb-lore-sub">${esc(r.page.name)}</span></td>
            <td>${esc(r.dcs)}</td>
            <td>${esc(r.loreName)}</td>
            <td class="bb-pass-list">${names(r.known)}</td>
            <td class="bb-fail-list">${names(r.failed)}</td>
            <td>${r.lore ? `<a data-action="reuse" data-uuid="${r.page.uuid}" data-index="${r.index}" data-tooltip="${esc(L("Reuse.Title"))}"
              aria-label="${esc(L("Reuse.Title"))}"><i class="fa-solid fa-copy" inert></i></a>` : ""}</td>
          </tr>`).join("")}</tbody>
        </table>
      </section>`).join("");
    const options = Object.keys(LoreTracker.FILTERS).map(key =>
      `<option value="${key}"${key === this.showing ? " selected" : ""}>${L(`Tracker.Filter.${key}`)}</option>`).join("");
    return `<div class="bb-lore-tracker-toolbar">
        <label>${L("Tracker.Show")} <select name="show">${options}</select></label>
        <button type="button" data-action="refresh"><i class="fa-solid fa-rotate" inert></i> ${L("Tracker.Refresh")}</button>
      </div>${sections || `<p class="bb-lore-empty">${L("Tracker.NoneLeft")}</p>`}`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    content.querySelector('select[name="show"]')?.addEventListener("change", event => {
      this.showing = event.currentTarget.value;
      this.render();
    });
  }
}

/* -------------------------------------------- */
/*  Add Lore Check dialog                       */
/* -------------------------------------------- */

function editedPage(menu) {
  const app = foundry.applications.instances.get(menu.view.dom.closest(".application")?.id);
  const doc = app?.document;
  if ( doc?.documentName === "JournalEntryPage" ) return doc;
  if ( doc?.documentName === "JournalEntry" ) return doc.pages.get(app.pageId) ?? null;
  return null;
}

async function advantageOptions() {
  await dnd5e.registry.ready;
  return ["backgrounds", "classes", "subclasses", "species"].map(key => ({
    label: dnd5e.registry[key].label,
    options: dnd5e.registry[key].options.map(o => [o.value, o.label])
  })).filter(g => g.options.length);
}

const option = (value, label, selected) => `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;
const field = (label, input) => `<div class="form-group"><label>${label}</label>${input}</div>`;

function checkSelect(selected) {
  const skills = Object.entries(CONFIG.DND5E.skills)
    .sort((a, b) => a[1].label.localeCompare(b[1].label))
    .map(([k, s]) => option(`skill:${k}`, s.label, `skill:${k}` === selected)).join("");
  const abilities = Object.entries(CONFIG.DND5E.abilities)
    .map(([k, a]) => option(`ability:${k}`, a.label, `ability:${k}` === selected)).join("");
  return `<select name="check"><optgroup label="${L("Insert.Skills")}">${skills}</optgroup>
    <optgroup label="${L("Insert.Abilities")}">${abilities}</optgroup></select>`;
}

const readDCs = text => String(text).split(/[\s,]+/).map(Number).filter(n => Number.isFinite(n) && (n > 0));
const labelText = text => text?.trim() ? `{${text.trim().replace(/[{}]/g, "")}}` : "";
const extraText = (adv, hideDC) => (adv.length ? ` adv=${adv.join(",")}` : "") + (hideDC ? " hidedc" : "");

function checkFirst(dialog, problem) {
  const form = dialog.element.querySelector("form");
  form.querySelector('button[data-action="ok"]')?.addEventListener("click", event => {
    const [message, input] = problem(form.elements) ?? [];
    if ( !message ) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    ui.notifications.warn(message);
    form.elements[input].focus();
  }, { capture: true });
}

async function insertLoreCheck(menu) {
  const page = editedPage(menu);
  const advGroups = (await advantageOptions()).map(g =>
    `<optgroup label="${esc(g.label)}">${g.options.map(([id, name]) => option(id, name)).join("")}</optgroup>`).join("");
  const pages = (page?.parent.pages.contents ?? [])
    .filter(p => p !== page).sort((a, b) => a.sort - b.sort)
    .map(p => option(p.id, p.name)).join("");

  const content = `
    ${field(L("Insert.Check"), checkSelect("skill:his"))}
    ${field(L("Insert.DC"), '<input type="text" name="dc" value="15" inputmode="numeric">')}
    <p class="hint bb-lore-secret-hint">${L("Insert.DCHint")}</p>
    ${field(L("Insert.HideDC"), '<input type="checkbox" name="hideDC">')}
    ${field(L("Insert.Type"), `<select name="type">${option("secret", L("Insert.TypeSecret"), true)}${option("page", L("Insert.TypePage"))}</select>`)}
    <div class="bb-lore-page-fields">
      ${field(L("Insert.Page"), `<select name="pageId"><option value=""></option>${pages}</select>`)}
      ${field(L("Insert.Uuid"), '<input type="text" name="uuid" placeholder="JournalEntry.xxxx.JournalEntryPage.xxxx">')}
      ${field(L("Insert.Hide"), '<input type="checkbox" name="hide" checked>')}
      <p class="hint">${L("Insert.PageHint")}</p>
    </div>
    ${advGroups ? `${field(L("Insert.Adv"), `<multi-select name="adv">${advGroups}</multi-select>`)}
      <p class="hint">${L("Insert.AdvHint")}</p>` : ""}
    ${field(L("Insert.Label"), `<input type="text" name="label" placeholder="${L("Insert.LabelHint")}">`)}
    <p class="hint bb-lore-secret-hint">${L("Insert.Hint")}</p>`;

  const data = await DialogV2.prompt({
    window: { title: L("Insert.Title"), icon: ICON },
    classes: ["bardbarian", "bb-lore-insert"],
    position: { width: 460 },
    content,
    ok: {
      label: L("Insert.Ok"),
      icon: "fa-solid fa-check",
      callback: (event, button) => new foundry.applications.ux.FormDataExtended(button.form).object
    },
    render: (event, dialog) => {
      const form = dialog.element.querySelector("form");
      const fields = form.querySelector(".bb-lore-page-fields");
      const sync = () => {
        fields.hidden = form.elements.type.value !== "page";
        for ( const hint of form.querySelectorAll(".bb-lore-secret-hint") ) hint.hidden = !fields.hidden;
        dialog.setPosition({ height: "auto" });
      };
      form.elements.type.addEventListener("change", sync);
      sync();
      checkFirst(dialog, ({ type, pageId, uuid }) =>
        (type.value === "page") && !pageId.value && !uuid.value.trim() ? [L("Insert.NoPage"), "pageId"] : null);
    },
    rejectClose: false
  });
  if ( !data ) return;

  const [kind, checkKey] = String(data.check).split(":");
  let dcs = [...new Set(readDCs(data.dc))].sort((a, b) => a - b);
  if ( !dcs.length ) dcs = [15];
  const adv = [...new Set(Array.isArray(data.adv) ? data.adv : list(data.adv))];
  const extra = extraText(adv, data.hideDC);
  const label = labelText(data.label);
  const { state } = menu.view;
  const schema = state.schema;
  const before = state.selection.$from.nodeBefore;
  const pad = (before?.isText && !/\s$/.test(before.text)) ? " " : "";
  const insertText = text => state.tr.replaceSelectionWith(schema.text(`${pad}@LoreCheck[${text}${extra}]${label}`), false);

  if ( data.type === "page" ) {
    const ref = data.uuid?.trim().replace(/^@UUID\[|\](\{.*\})?$/g, "") || data.pageId;
    if ( !ref ) return ui.notifications.warn(L("Insert.NoPage"));
    const target = resolvePage(ref, page);
    if ( !target ) return ui.notifications.warn(L("Warn.Missing"));
    if ( data.hide && (target.ownership.default !== CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE) ) {
      await target.update({ "ownership.default": CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE });
    }
    const pageRef = (target.parent === page?.parent) ? target.id : target.uuid;
    return menu.view.dispatch(insertText(`${checkKey} dc=${dcs[0]} page=${pageRef}`).scrollIntoView());
  }

  const ids = dcs.map(() => `secret-${foundry.utils.randomID()}`);
  const tr = insertText(`${checkKey} dc=${dcs.join(",")} secret=${ids.join(",")}`);
  const name = checkName({ [kind]: checkKey });
  const blocks = ids.map((id, i) => schema.nodes.secret.create({
    id, classes: "bb-lore-block",
    _preserve: { "data-lore-check": L("LoreTag", { label: L("Label", { check: name, dc: dcs[i] }) }) }
  }, schema.nodes.paragraph.create(null, schema.text(
    dcs.length > 1 ? L("Insert.SecretTierText", { dc: dcs[i] }) : L("Insert.SecretText")))));

  // Put the blocks after the nearest ancestor that can hold a Secret block.
  const $pos = tr.selection.$to;
  let at = $pos.depth ? $pos.after(1) : $pos.pos;
  for ( let d = $pos.depth; d > 0; d-- ) {
    const index = $pos.indexAfter(d - 1);
    if ( $pos.node(d - 1).canReplaceWith(index, index, schema.nodes.secret) ) { at = $pos.after(d); break; }
  }
  menu.view.dispatch(tr.insert(at, blocks).scrollIntoView());
}

/* -------------------------------------------- */
/*  Reusing a check                             */
/* -------------------------------------------- */

function pagesFor(entry, lorePage) {
  return entry.pages.contents.filter(p => (p.type === "text") && (p !== lorePage)
    && ((p.text?.format ?? CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML) === CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML))
    .sort((a, b) => a.sort - b.sort);
}

function copyBlocks(source, target, config, dcs, name) {
  const template = document.createElement("template");
  template.innerHTML = source.text.content ?? "";
  const blocks = config.secrets.map(id => template.content.querySelector(`section.secret#${CSS.escape(id)}`));
  if ( blocks.includes(null) ) return null;
  const outer = blocks.filter(b => !blocks.some(other => (other !== b) && other.contains(b)));
  const copies = new Map();
  for ( const section of outer.flatMap(b => [b, ...b.querySelectorAll("section.secret")]) ) {
    if ( section.id ) copies.set(section.id, section.id = `secret-${foundry.utils.randomID()}`);
    section.classList.remove("revealed");
  }
  blocks.forEach((block, i) => {
    block.classList.add("bb-lore-block");
    block.dataset.loreCheck = L("LoreTag", { label: L("Label", { check: name, dc: dcs[i] }) });
  });
  const html = outer.map(b => b.outerHTML).join("").replace(PATTERN, all => all
    .replace(/(\ssecret=)([^\s\]]+)/i, (match, start, ids) => start + ids.split(",").map(id => copies.get(id) ?? id).join(","))
    .replace(/(\spage=)([^\s\]"]+)/i, (match, start, ref) => {
      const page = (source.parent === target.parent) ? null : resolvePage(ref, source);
      return start + (page?.uuid ?? ref);
    }));
  return { ids: config.secrets.map(id => copies.get(id)), html };
}

async function reuseCheck(source, { config, label }) {
  if ( isUnreadable(source) ) return ui.notifications.warn(L("Lock.NoKeyHere"));
  const lorePage = config.secret ? null : resolvePage(config.page, source);
  const kindOf = value => { const [kind, key] = value.split(":"); return { skill: null, ability: null, [kind]: key }; };
  const pageOptions = entry => pagesFor(entry, lorePage).map(p => option(p.id, p.name, p === source)).join("");
  const journals = game.journal.contents.filter(e => pagesFor(e, lorePage).length)
    .sort((a, b) => a.name.localeCompare(b.name)).map(e => option(e.id, e.name, e === source.parent)).join("");
  const pageOf = ({ journal, page }) => game.journal.get(journal.value)?.pages.get(page.value);

  const data = await DialogV2.prompt({
    window: { title: L("Reuse.Title"), icon: "fa-solid fa-copy" },
    classes: ["bardbarian", "bb-lore-insert"],
    position: { width: 460 },
    content: `
      ${field(L("Insert.Check"), checkSelect(config.skill ? `skill:${config.skill}` : `ability:${config.ability}`))}
      ${field(L("Insert.DC"), `<input type="text" name="dc" value="${config.dcs.join(", ")}" inputmode="numeric">`)}
      ${field(L("Insert.HideDC"), `<input type="checkbox" name="hideDC"${config.hideDC ? " checked" : ""}>`)}
      ${field(L("Reuse.Journal"), `<select name="journal">${journals}</select>`)}
      ${field(L("Reuse.Page"), `<select name="page">${pageOptions(source.parent)}</select>`)}
      ${field(L("Insert.Label"), `<input type="text" name="label" value="${esc(label)}" placeholder="${L("Insert.LabelHint")}">`)}
      <p class="hint">${L(config.secret ? "Reuse.HintSecret" : "Reuse.HintPage")}</p>`,
    ok: {
      label: L("Insert.Ok"), icon: "fa-solid fa-check",
      callback: (event, button) => {
        const { check, dc, hideDC, label: text } = button.form.elements;
        return { check: check.value, dcs: readDCs(dc.value), hideDC: hideDC.checked, label: text.value, target: pageOf(button.form.elements) };
      }
    },
    render: (event, dialog) => {
      const { journal, page } = dialog.element.querySelector("form").elements;
      journal.addEventListener("change", () => page.innerHTML = pageOptions(game.journal.get(journal.value)));
      checkFirst(dialog, elements => {
        const target = pageOf(elements);
        if ( !target ) return [L("Reuse.NoPage"), "page"];
        const needed = config.secrets.length || 1;
        if ( readDCs(elements.dc.value).length !== needed ) return [L(needed > 1 ? "Reuse.DCCount" : "Reuse.OneDC", { count: needed }), "dc"];
        const kind = kindOf(elements.check.value);
        const twin = (config.secret && (target !== source)) ? null
          : findCheck(target, { ...kind, secret: config.secret, pageUuid: lorePage?.uuid });
        return twin ? [L("Reuse.Twin", { check: checkName(kind) }), "check"] : null;
      });
    },
    rejectClose: false
  });
  if ( !data ) return;

  const { check, dcs, hideDC, target } = data;
  if ( isUnreadable(target) ) return ui.notifications.warn(L("Lock.NoKeyHere"));
  let lore = config.secret ? `secret=${config.secrets.join(",")}`
    : `page=${lorePage.parent === target.parent ? lorePage.id : lorePage.uuid}`;
  let blocks = "";
  if ( config.secret && (target !== source) ) {
    const copy = copyBlocks(source, target, config, dcs, checkName(kindOf(check)));
    if ( !copy ) return ui.notifications.warn(L("Warn.Missing"));
    if ( isPageLocked(source) && !isPageLocked(target) && !isJournalLocked(target.parent) && !await confirmUnlockedCopy() ) return;
    lore = `secret=${copy.ids.join(",")}`;
    blocks = copy.html;
  }
  const text = `@LoreCheck[${check.split(":")[1]} dc=${dcs.join(",")} ${lore}${extraText(config.adv, hideDC)}]${labelText(data.label)}`;
  const saved = await target.update({ text: { content: `${target.text.content ?? ""}<p>${esc(text)}</p>${blocks}` } });
  if ( !saved ) return;
  ui.notifications.info(L("Reuse.Done", { page: target.name }));
  openPage(target);
}

function confirmUnlockedCopy() {
  return DialogV2.confirm({
    classes: ["bardbarian"],
    window: { title: L("Reuse.Title"), icon: "fa-solid fa-lock-open" },
    position: { width: 460 },
    content: `<p>${L("Reuse.NotLocked")}</p>`,
    yes: { label: L("Reuse.CopyAnyway") },
    no: { label: L("Lock.KeyMade.No"), default: true },
    rejectClose: false
  });
}
