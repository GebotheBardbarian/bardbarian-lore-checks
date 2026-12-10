// Bardbarian's Lore Checks
// Usage: @LoreCheck[his dc=15 page=<page id or UUID>]{Label} or @LoreCheck[his dc=10,15 secret=<id>,<id>]{Label}

const MODULE = "bardbarian-lore-checks";
const SOCKET = `module.${MODULE}`;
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

Hooks.once("init", () => {
  const settings = { lockFailed: true, unlockLongRest: false, unlockLevelUp: false, privateRolls: false,
    chatCard: true, offerShare: false };
  for ( const [key, value] of Object.entries(settings) ) {
    game.settings.register(MODULE, key, {
      name: `BBLORE.Settings.${key}.Name`, hint: `BBLORE.Settings.${key}.Hint`,
      scope: "world", config: true, type: Boolean, default: value
    });
  }

  CONFIG.TextEditor.enrichers.push({
    id: `${MODULE}.lore-check`, pattern: PATTERN, enricher: enrichLoreCheck, onRender: onRenderLoreCheck
  });

  CONFIG.ux.TextEditor = class LoreChecksTextEditor extends CONFIG.ux.TextEditor {
    static async enrichHTML(content, options={}) {
      return super.enrichHTML(revealOwnSecrets(content, options), options);
    }
  };
});

Hooks.once("ready", () => {
  game.socket.on(SOCKET, data => {
    if ( (data?.action === "offerShare") && game.user.isGM ) offerShare(data);
    else if ( !isActiveGM() ) return;
    else if ( data?.action === "record" ) handleRequest(data);
    else if ( data?.action === "unlockActor" ) onRestUnlock(data);
  });
  game.modules.get(MODULE).api = { openTracker: () => LoreTracker.open() };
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
  const request = { action: "unlockActor", actorUuid: actor.uuid, userId: game.user.id };
  if ( isActiveGM() ) onRestUnlock(request);
  else game.socket.emit(SOCKET, request);
});

function onClassItem(item) {
  if ( (item.type === "class") && item.actor && isActiveGM() && setting("unlockLevelUp") ) unlockActor(item.actor);
}
Hooks.on("createItem", onClassItem);
Hooks.on("updateItem", (item, changes) => { if ( "levels" in (changes.system ?? {}) ) onClassItem(item); });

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
  const slug = value.slugify({ strict: true });
  const found = CONFIG.DND5E.enrichmentLookup[type][slug];
  return found ? (found.key ?? slug) : undefined;
}

function parseConfig(text) {
  const config = {};
  const dcs = [];
  for ( const part of text.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [] ) {
    const [key, value] = part.replace(/"/g, "").split("=");
    if ( value !== undefined ) config[key.toLowerCase()] = value;
    else if ( key.toLowerCase() === "hidedc" ) config.hideDC = true;
    else if ( Number.isNumeric(key) ) dcs.push(Number(key));
    else if ( lookupKey("skills", key) ) config.skill = lookupKey("skills", key);
    else if ( lookupKey("abilities", key) ) config.ability = lookupKey("abilities", key);
  }
  config.skill = lookupKey("skills", config.skill);
  config.ability = lookupKey("abilities", config.ability);
  config.dcs = [...list(config.dc).map(Number), ...dcs].filter(Number.isFinite);
  config.dc = config.dcs.length ? Math.min(...config.dcs) : undefined;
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

/** The roll settings a check button or chat card carries. */
function readCheck(data) {
  return { skill: data.skill || null, ability: data.ability || null, dc: Number(data.dc),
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
    .map(m => ({ config: parseConfig(m.groups.config), label: m.groups.label }))
    .filter(({ config }) => isValid(config));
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

function isLocked(entry) {
  return !!entry && !entry.success && setting("lockFailed");
}

function knownUsers({ source, lorePage, secrets=[] }) {
  const players = game.users.filter(u => !u.isGM);
  if ( secrets.length ) return players.filter(u => knowsSecret(source, secrets, u));
  return lorePage ? players.filter(u => lorePage.testUserPermission(u, OBSERVER())) : [];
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

async function updateRevealed(source, secrets, change) {
  const revealed = revealedSecrets(source);
  const update = {};
  for ( const id of secrets ) {
    const current = revealed[id] ?? [];
    const ids = change(current);
    if ( ids.length !== current.length ) update[`flags.${MODULE}.revealed.${id}`] = ids;
  }
  if ( !foundry.utils.isEmpty(update) ) await source.update(update);
}

async function grant({ source, lorePage, secrets=[] }, users) {
  const ids = users.map(u => u.id);
  if ( secrets.length ) return updateRevealed(source, secrets, current => [...new Set([...current, ...ids])]);
  const update = {};
  for ( const id of ids ) {
    if ( (lorePage.ownership[id] ?? -Infinity) < OBSERVER() ) update[`ownership.${id}`] = OBSERVER();
  }
  if ( !foundry.utils.isEmpty(update) ) await lorePage.update(update);
}

async function hide({ source, lorePage, secrets=[] }, user) {
  if ( secrets.length ) return updateRevealed(source, secrets, current => current.filter(id => id !== user.id));
  const ownership = { ...lorePage.ownership };
  delete ownership[user.id];
  await lorePage.update({ ownership }, { diff: false, recursive: false });
}

function confirmShare(content, icon="fa-solid fa-users") {
  return DialogV2.confirm({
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
  group.classList.add("roll-link-group", "bb-lore-check");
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
    if ( lorePage ) group.append(iconLink("bb-lore-gm", "open", "fa-solid fa-eye", L("Tooltip.Open")));
    group.append(iconLink("bb-lore-gm", "share", "fa-solid fa-users", L("Tooltip.Share")));
    if ( lorePage && playersCanSee(lorePage) ) {
      const warn = document.createElement("i");
      warn.className = "fa-solid fa-triangle-exclamation bb-lore-warn";
      warn.dataset.tooltip = L("Tooltip.Visible");
      group.append(warn);
    }

    const allTries = loreTries(source, key);
    for ( const user of knownUsers({ source, lorePage, secrets: config.secrets }) ) {
      const passed = allTries.find(t => t.success && (t.userId === user.id));
      const name = knownName(user, allTries);
      const tooltip = passed
        ? L("Tooltip.KnownPassed", { name, check: passed.check ?? checkName(config), total: passed.total })
        : L("Tooltip.KnownShared", { name });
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
  if ( known ) {
    group.classList.add("bb-known");
    link.dataset.tooltip = L(lorePage ? "Tooltip.Known" : "Tooltip.KnownSecret");
  } else if ( actor && isLocked(tries[actor.id]) ) {
    group.classList.add("bb-locked");
    link.dataset.tooltip = L("Tooltip.Locked");
  } else {
    const adv = advantageSource(actor, config.adv);
    link.dataset.tooltip = adv ? L("Tooltip.RollAdv", { source: adv.name }) : L("Tooltip.Roll");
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
    case "share": {
      if ( !await confirmShare(L("ShareDialog.Manual")) ) return;
      const party = partyUsers();
      if ( !party.length ) return ui.notifications.warn(L("Warn.NoParty"));
      await grant(lore, party);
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

async function rollCheck(event, check, { source, lorePage, secrets, root=document, messageId=null }) {
  if ( !game.user.isGM ) {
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
    if ( !actor ) return ui.notifications.warn(L("Warn.NoActor"));
    actors = [actor];
  }

  const { skill, ability, dc, adv, hideDC } = check;
  const tries = checkTries(source, secrets[0] ?? lorePage.id, skill ?? ability);
  const rollMode = ("blind" in (CONFIG.ChatMessage.modes ?? {})) ? "blind" : CONST.DICE_ROLL_MODES.BLIND;
  const message = setting("privateRolls") ? { rollMode } : {};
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

    const success = roll.total >= dc;
    let note;
    if ( game.user.isGM ) note = success ? "Notify.Pass" : "Notify.Fail";
    else if ( !success ) note = "Notify.YouFail";
    else note = messageId ? "Notify.YouPassChat" : lorePage ? "Notify.YouPassPage" : "Notify.YouPassSecret";
    ui.notifications.info(L(note, { name: actor.name }));

    const request = {
      action: "record", userId: game.user.id, actorUuid: actor.uuid, sourceUuid: source.uuid,
      pageUuid: lorePage?.uuid ?? null, secret: secrets[0] ?? null, skill, ability, total: roll.total, messageId
    };
    if ( isActiveGM() ) await handleRequest(request);
    else game.socket.emit(SOCKET, request);
  }
}

/* -------------------------------------------- */
/*  GM side                                     */
/* -------------------------------------------- */

async function handleRequest(data) {
  const user = game.users.get(data.userId);
  const actor = await fromUuid(data.actorUuid ?? "");
  const source = await fromUuid(data.sourceUuid ?? "");
  const lorePage = data.pageUuid ? await fromUuid(data.pageUuid) : null;
  if ( !user || !(actor instanceof Actor) || (source?.documentName !== "JournalEntryPage") ) return;
  if ( (!lorePage && !data.secret) || !actor.testUserPermission(user, "OWNER") ) return;
  if ( !source.testUserPermission(user, OBSERVER()) && !postedFor(data, source) ) return;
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
  if ( !success ) return;

  const users = new Set(game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER")));
  if ( !user.isGM ) users.add(user);
  const lore = { source, lorePage, secrets: passedTiers(config, total) };
  await grant(lore, [...users]);
  if ( users.size && (setting("chatCard") || data.messageId) ) await postChatCard(actor, lore, [...users]);

  if ( setting("offerShare") ) {
    const offer = {
      action: "offerShare", sourceUuid: source.uuid, pageUuid: lorePage?.uuid ?? null, secret: config.secret ?? null,
      skill: config.skill ?? null, ability: config.ability ?? null, actorId: actor.id
    };
    game.socket.emit(SOCKET, offer);
    offerShare(offer);
  }
}

/** A player who can't see the source page may still roll from a check the GM posted to chat. */
function postedFor(data, source) {
  const message = game.messages.get(data.messageId ?? "");
  const request = message?.author?.isGM ? message.getFlag(MODULE, "request") : null;
  if ( request?.sourceUuid !== source.uuid ) return false;
  return ((request.skill ?? null) === (data.skill ?? null)) && ((request.ability ?? null) === (data.ability ?? null))
    && ((request.secrets?.[0] ?? null) === data.secret) && (request.pageUuid === data.pageUuid);
}

async function onRestUnlock(data) {
  if ( !setting("unlockLongRest") ) return;
  const user = game.users.get(data?.userId);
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

async function offerShare(data) {
  const source = await fromUuid(data.sourceUuid ?? "");
  const lorePage = data.pageUuid ? await fromUuid(data.pageUuid) : null;
  if ( source?.documentName !== "JournalEntryPage" ) return;
  const found = findCheck(source, { secret: data.secret, pageUuid: lorePage?.uuid, skill: data.skill, ability: data.ability });
  if ( !found ) return;
  const { config, label } = found;
  const passed = source.getFlag(MODULE, `attempts.${config.secret ?? lorePage?.id}.${config.skill ?? config.ability}.${data.actorId}`);
  if ( !passed?.success || !partyUsers().length ) return;

  const body = L("ShareDialog.Body", {
    name: esc(passed.name), check: esc(label ?? checkLabel(config)), topic: esc(lorePage?.name ?? source.name)
  });
  if ( !await confirmShare(body, ICON) ) return;
  await grant({ source, lorePage, secrets: passedTiers(config, passed.total) }, partyUsers());
  ui.notifications.info(L("Notify.Shared"));
}

/* -------------------------------------------- */
/*  Chat                                        */
/* -------------------------------------------- */

async function postChatCard(actor, { source, lorePage, secrets=[] }, users) {
  const target = lorePage ?? source;
  const canOpen = users.every(u => target.testUserPermission(u, OBSERVER()));
  const link = canOpen ? `<p>@UUID[${target.uuid}]{${esc(target.name).replace(/[{}]/g, "")}}</p>` : "";
  const html = document.createElement("template");
  html.innerHTML = secrets.length ? (source.text?.content ?? "") : "";
  const text = secrets.map(id => html.content.querySelector(`section.secret#${CSS.escape(id)}`)?.innerHTML ?? "").join("");
  const details = text ? `<details class="bb-lore-text"><summary>${L("Chat.ShowLore")}</summary>${text}</details>` : "";
  await ChatMessage.implementation.create({
    content: `<div class="bb-lore-card">
      <p><i class="${ICON}" inert></i> ${L("Chat.Recalled")}</p>
      ${link}${details}
    </div>`,
    speaker: ChatMessage.implementation.getSpeaker({ actor }),
    whisper: users.map(u => u.id)
  });
}

async function postRequest(group, { source, lorePage, secrets }) {
  const check = readCheck(group.dataset);
  const label = group.querySelector(".bb-lore-roll")?.textContent.trim() || checkLabel(check);
  const shown = check.hideDC && (label === checkLabel(check, { player: false })) ? checkName(check) : label;
  const prompt = await DialogV2.prompt({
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
    content: `<div class="bb-lore-card bb-lore-request">
      <p><i class="${ICON}" inert></i> <strong>${esc(shown)}</strong></p>
      ${prompt ? `<p class="bb-lore-request-prompt">${esc(prompt)}</p>` : ""}
      <button type="button" data-bb-request><i class="fa-solid fa-dice-d20" inert></i> ${L("PostDialog.Roll", { check: esc(checkName(check)) })}</button>
    </div>`,
    speaker: ChatMessage.implementation.getSpeaker({ user: game.user }),
    flags: { [MODULE]: { request: { ...check, sourceUuid: source.uuid, pageUuid: lorePage?.uuid ?? null, secrets } } }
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
    classes: ["bb-lore-tracker"],
    window: { title: "BBLORE.Tracker.Title", icon: ICON, resizable: true },
    position: { width: 720, height: 600 },
    actions: {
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

  static collect() {
    const byName = (a, b) => a.name.localeCompare(b.name);
    return game.journal.contents.sort(byName).map(entry => {
      const rows = entry.pages.contents.sort((a, b) => a.sort - b.sort).flatMap(page => checksOn(page).map(({ config, label }) => {
        const lorePage = config.secret ? null : resolvePage(config.page, page);
        const lore = config.secret ?? lorePage?.id;
        const tries = lore ? loreTries(page, lore) : [];
        return {
          page,
          label: label ?? checkLabel(config),
          dcs: config.dcs.join(", "),
          lore: config.secret ? L("Tracker.SecretLore", { count: config.secrets.length }) : (lorePage?.name ?? L("Tracker.Missing")),
          known: knownUsers({ source: page, lorePage, secrets: config.secrets }).map(u => knownName(u, tries)),
          failed: Object.values(lore ? checkTries(page, lore, config.skill ?? config.ability) : {})
            .filter(t => !t.success).map(t => t.name)
        };
      }));
      return { entry, rows };
    }).filter(j => j.rows.length);
  }

  async _renderHTML() {
    const journals = LoreTracker.collect();
    if ( !journals.length ) return `<p class="bb-lore-empty">${L("Tracker.Empty")}</p>`;
    const names = n => n.length ? esc(game.i18n.getListFormatter().format(n)) : "&mdash;";
    const sections = journals.map(({ entry, rows }) => `
      <section>
        <h3>${esc(entry.name)}</h3>
        <table>
          <thead><tr>
            <th>${L("Tracker.Check")}</th><th>${L("Tracker.DC")}</th><th>${L("Tracker.Lore")}</th>
            <th>${L("Tracker.Known")}</th><th>${L("Tracker.Failed")}</th>
          </tr></thead>
          <tbody>${rows.map(r => `<tr>
            <td><a data-action="openPage" data-uuid="${r.page.uuid}" data-tooltip="${esc(r.page.name)}">${esc(r.label)}</a>
              <span class="bb-lore-sub">${esc(r.page.name)}</span></td>
            <td>${esc(r.dcs)}</td>
            <td>${esc(r.lore)}</td>
            <td class="bb-pass-list">${names(r.known)}</td>
            <td class="bb-fail-list">${names(r.failed)}</td>
          </tr>`).join("")}</tbody>
        </table>
      </section>`).join("");
    return `<div class="bb-lore-tracker-toolbar">
        <button type="button" data-action="refresh"><i class="fa-solid fa-rotate" inert></i> ${L("Tracker.Refresh")}</button>
      </div>${sections}`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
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
  const groups = Object.fromEntries(ADVANTAGE_TYPES.map(t => [t, new Map()]));
  const add = ({ type, name, system }) => {
    if ( !ADVANTAGE_TYPES.includes(type) ) return;
    const id = system?.identifier || name.slugify({ strict: true });
    if ( id && !groups[type].has(id) ) groups[type].set(id, name);
  };
  game.items.forEach(add);
  for ( const pack of game.packs.filter(p => p.documentName === "Item") ) {
    (await pack.getIndex({ fields: ["system.identifier"] })).forEach(add);
  }
  return ADVANTAGE_TYPES.map(type => ({
    label: game.i18n.localize(`TYPES.Item.${type}Pl`),
    options: [...groups[type]].sort((a, b) => a[1].localeCompare(b[1]))
  })).filter(g => g.options.length);
}

async function insertLoreCheck(menu) {
  const page = editedPage(menu);
  const option = (value, label, selected) => `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;
  const advGroups = (await advantageOptions()).map(g =>
    `<optgroup label="${esc(g.label)}">${g.options.map(([id, name]) => option(id, name)).join("")}</optgroup>`).join("");
  const skills = Object.entries(CONFIG.DND5E.skills)
    .sort((a, b) => a[1].label.localeCompare(b[1].label))
    .map(([k, s]) => option(`skill:${k}`, s.label, k === "his")).join("");
  const abilities = Object.entries(CONFIG.DND5E.abilities).map(([k, a]) => option(`ability:${k}`, a.label)).join("");
  const pages = (page?.parent.pages.contents ?? [])
    .filter(p => p !== page).sort((a, b) => a.sort - b.sort)
    .map(p => option(p.id, p.name)).join("");
  const field = (label, input) => `<div class="form-group"><label>${label}</label>${input}</div>`;

  const content = `
    ${field(L("Insert.Check"), `<select name="check"><optgroup label="${L("Insert.Skills")}">${skills}</optgroup>
      <optgroup label="${L("Insert.Abilities")}">${abilities}</optgroup></select>`)}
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
    classes: ["bb-lore-insert"],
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
    },
    rejectClose: false
  });
  if ( !data ) return;

  const [kind, checkKey] = String(data.check).split(":");
  let dcs = String(data.dc).split(/[\s,]+/).map(Number).filter(n => Number.isFinite(n) && (n > 0));
  dcs = [...new Set(dcs)].sort((a, b) => a - b);
  if ( !dcs.length ) dcs = [15];
  const adv = [...new Set(Array.isArray(data.adv) ? data.adv : list(data.adv))];
  const extra = (adv.length ? ` adv=${adv.join(",")}` : "") + (data.hideDC ? " hidedc" : "");
  const label = data.label?.trim() ? `{${data.label.trim().replace(/[{}]/g, "")}}` : "";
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
