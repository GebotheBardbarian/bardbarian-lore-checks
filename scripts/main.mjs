// Bardbarian's Lore Checks
// Usage: @LoreCheck[his dc=15 page=<page id or UUID>]{Label} or @LoreCheck[his dc=10,15 secret=<id>,<id>]{Label}

const MODULE = "bardbarian-lore-checks";
const SOCKET = `module.${MODULE}`;
const L = (key, data) => data ? game.i18n.format(`BBLORE.${key}`, data) : game.i18n.localize(`BBLORE.${key}`);
const OBSERVER = () => CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER;
const PATTERN = /@LoreCheck\[(?<config>[^\]]+)](?:{(?<label>[^}]+)})?/gi;
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));

Hooks.once("init", () => {
  const setting = (key, defaultValue) => game.settings.register(MODULE, key, {
    name: `BBLORE.Settings.${key}.Name`,
    hint: `BBLORE.Settings.${key}.Hint`,
    scope: "world",
    config: true,
    type: Boolean,
    default: defaultValue
  });
  setting("lockFailed", true);
  setting("offerShare", false);
  setting("chatCard", true);
  setting("privateRolls", false);
  setting("unlockLongRest", false);
  setting("unlockLevelUp", false);

  CONFIG.TextEditor.enrichers.push({
    id: `${MODULE}.lore-check`,
    pattern: PATTERN,
    enricher: enrichLoreCheck,
    onRender: onRenderLoreCheck
  });

  const Base = CONFIG.ux.TextEditor;
  CONFIG.ux.TextEditor = class LoreChecksTextEditor extends Base {
    static async enrichHTML(content, options={}) {
      return super.enrichHTML(revealOwnSecrets(content, options), options);
    }
  };
});

Hooks.once("ready", () => {
  game.socket.on(SOCKET, data => {
    if ( (data?.action === "record") && game.users.activeGM?.isSelf ) handleRequest(data);
    else if ( (data?.action === "offerShare") && game.user.isGM ) offerShare(data);
    else if ( (data?.action === "unlockActor") && game.users.activeGM?.isSelf ) onRestUnlock(data);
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
  if ( (config?.type !== "long") || !game.settings.get(MODULE, "unlockLongRest") ) return;
  const request = { action: "unlockActor", actorUuid: actor.uuid, userId: game.user.id };
  if ( game.users.activeGM?.isSelf ) onRestUnlock(request);
  else game.socket.emit(SOCKET, request);
});

Hooks.on("updateItem", (item, changes) => {
  if ( (item.type !== "class") || !("levels" in (changes.system ?? {})) ) return;
  if ( game.users.activeGM?.isSelf && game.settings.get(MODULE, "unlockLevelUp") && item.actor ) unlockActor(item.actor);
});
Hooks.on("createItem", item => {
  if ( (item.type !== "class") || !item.actor ) return;
  if ( game.users.activeGM?.isSelf && game.settings.get(MODULE, "unlockLevelUp") ) unlockActor(item.actor);
});

Hooks.on("renderChatMessageHTML", (message, html) => {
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
    icon: '<i class="fa-solid fa-book-open-reader fa-fw"></i>',
    scope: menu.constructor._MENU_ITEM_SCOPES?.TEXT ?? "text",
    cmd: () => insertLoreCheck(menu)
  });
});

Hooks.on("renderJournalDirectory", (app, html) => {
  if ( !game.user.isGM ) return;
  const actions = html.querySelector(".header-actions");
  if ( !actions || actions.querySelector(".bb-lore-tracker-open") ) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "bb-lore-tracker-open";
  button.innerHTML = `<i class="fa-solid fa-book-open-reader" inert></i> ${L("Tracker.Button")}`;
  button.addEventListener("click", () => LoreTracker.open());
  actions.append(button);
});

function parseConfig(text) {
  const config = { values: [] };
  for ( const part of text.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [] ) {
    const [key, value] = part.split("=");
    if ( value === undefined ) config.values.push(key.replace(/(^"|"$)/g, ""));
    else config[key.toLowerCase()] = value.replace(/(^"|"$)/g, "");
  }
  const lookup = CONFIG.DND5E.enrichmentLookup;
  const dcs = config.dc ? String(config.dc).split(",").map(Number) : [];
  for ( const value of config.values ) {
    const slug = value.slugify({ strict: true });
    if ( value.toLowerCase() === "hidedc" ) config.hideDC = true;
    else if ( value in CONFIG.DND5E.skills ) config.skill = value;
    else if ( value in CONFIG.DND5E.abilities ) config.ability = value;
    else if ( slug in lookup.skills ) config.skill = lookup.skills[slug].key ?? slug;
    else if ( slug in lookup.abilities ) config.ability = lookup.abilities[slug].key ?? slug;
    else if ( Number.isNumeric(value) ) dcs.push(Number(value));
  }
  if ( config.skill && !(config.skill in CONFIG.DND5E.skills) ) {
    config.skill = lookup.skills[config.skill.slugify({ strict: true })]?.key ?? config.skill;
  }
  if ( config.ability && !(config.ability in CONFIG.DND5E.abilities) ) {
    config.ability = lookup.abilities[config.ability.slugify({ strict: true })]?.key ?? config.ability;
  }
  config.dcs = dcs.filter(Number.isFinite);
  config.dc = config.dcs.length ? Math.min(...config.dcs) : undefined;
  config.secrets = config.secret ? config.secret.split(",").map(s => s.trim()).filter(Boolean) : [];
  config.secret = config.secrets[0];
  config.adv = config.adv ? config.adv.split(",").map(s => s.trim().slugify({ strict: true })).filter(Boolean) : [];
  return config;
}

function tiersOf(config) {
  return config.secrets.map((id, i) => ({ id, dc: config.dcs[i] ?? config.dcs.at(-1) }));
}

function checkKeyOf(config) {
  return config.skill ?? config.ability;
}

function checkName(config) {
  return config.skill ? CONFIG.DND5E.skills[config.skill]?.label : CONFIG.DND5E.abilities[config.ability]?.label;
}

function checkLabel(config, { player=!game.user.isGM }={}) {
  if ( config.hideDC && player ) return checkName(config);
  return L("Label", { check: checkName(config), dc: config.dc });
}

function resolvePage(ref, relativeTo) {
  if ( !ref ) return null;
  if ( ref.includes(".") ) return fromUuidSync(ref, { relative: relativeTo, strict: false });
  const entry = relativeTo?.documentName === "JournalEntryPage" ? relativeTo.parent
    : relativeTo?.documentName === "JournalEntry" ? relativeTo : null;
  return entry?.pages.get(ref) ?? entry?.pages.getName(ref) ?? null;
}

function checksOn(page) {
  const out = [];
  for ( const m of (page?.text?.content ?? "").matchAll(PATTERN) ) {
    const config = parseConfig(m.groups.config);
    const valid = (config.skill in CONFIG.DND5E.skills) || (config.ability in CONFIG.DND5E.abilities);
    if ( valid && Number.isFinite(config.dc) && (config.page || config.secret) ) out.push({ config, label: m.groups.label });
  }
  return out;
}

function findCheck(source, { secret, pageUuid, skill, ability }) {
  return checksOn(source).find(({ config }) => {
    if ( (config.skill ?? null) !== (skill ?? null) || (config.ability ?? null) !== (ability ?? null) ) return false;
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
  const out = [];
  for ( const [check, tries] of Object.entries(source.getFlag(MODULE, `attempts.${lore}`) ?? {}) ) {
    for ( const [actorId, t] of Object.entries(tries ?? {}) ) {
      if ( t ) out.push({ ...t, path: `attempts.${lore}.${check}.${actorId}` });
    }
  }
  return out;
}

function isLocked(entry) {
  return !!entry && !entry.success && game.settings.get(MODULE, "lockFailed");
}

function knownUsers({ source, lorePage, secrets=[] }) {
  const players = game.users.filter(u => !u.isGM);
  if ( secrets.length ) return players.filter(u => knowsSecret(source, secrets, u));
  return lorePage ? players.filter(u => lorePage.testUserPermission(u, OBSERVER())) : [];
}

function knownName(user, tries=[]) {
  const passed = tries.find(t => t.success && (t.userId === user.id));
  return passed?.name ?? user.character?.name ?? user.name;
}

function playerOwners(actor) {
  return game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER"));
}

function partyUsers() {
  return game.users.filter(u => !u.isGM && u.character);
}

function privateMode() {
  return ("blind" in (CONFIG.ChatMessage.modes ?? {})) ? "blind" : CONST.DICE_ROLL_MODES.BLIND;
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
  return actor.items.find(i => ["background", "class", "subclass", "race"].includes(i.type)
    && (adv.includes(i.system.identifier) || adv.includes(i.name.slugify({ strict: true })))) ?? null;
}

function openPage(page) {
  const entry = page.parent;
  if ( !entry.visible && page.testUserPermission(game.user, OBSERVER()) ) entry._temporaryObserver = true;
  entry.sheet.render({ force: true, pageId: page.id });
}

async function grant({ source, lorePage, secrets=[] }, users) {
  if ( secrets.length ) {
    const revealed = revealedSecrets(source);
    const update = {};
    for ( const id of secrets ) {
      const current = revealed[id] ?? [];
      const ids = [...new Set([...current, ...users.map(u => u.id)])];
      if ( ids.length !== current.length ) update[`flags.${MODULE}.revealed.${id}`] = ids;
    }
    if ( !foundry.utils.isEmpty(update) ) await source.update(update);
    return;
  }
  const update = {};
  for ( const user of users ) {
    if ( (lorePage.ownership[user.id] ?? -Infinity) < OBSERVER() ) update[`ownership.${user.id}`] = OBSERVER();
  }
  if ( !foundry.utils.isEmpty(update) ) await lorePage.update(update);
}

function revealOwnSecrets(content, options) {
  const page = options.relativeTo;
  if ( !content || (page?.documentName !== "JournalEntryPage") || !String(content).includes("@LoreCheck") ) return content;
  const blocks = new Map();
  for ( const m of String(content).matchAll(PATTERN) ) {
    const config = parseConfig(m.groups.config);
    for ( const tier of tiersOf(config) ) {
      const block = blocks.get(tier.id) ?? { labels: [], lore: config.secret };
      block.labels.push(L("Label", { check: checkName(config), dc: tier.dc }));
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
    section.dataset.loreCheck = L("LoreTag", { label: or.format([...new Set(labels)]) });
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

async function enrichLoreCheck(match, options) {
  const config = parseConfig(match.groups.config);
  const source = options.relativeTo;
  const validCheck = (config.skill in CONFIG.DND5E.skills) || (config.ability in CONFIG.DND5E.abilities);
  if ( !validCheck || !Number.isFinite(config.dc) || (source?.documentName !== "JournalEntryPage")
    || (!config.page && !config.secret) ) {
    console.warn(`${MODULE} | Could not build a lore check from "${match[0]}".`);
    return null;
  }

  const lorePage = config.secret ? null : resolvePage(config.page, source);
  const key = config.secret ?? lorePage?.id;
  const check = checkKeyOf(config);

  const group = document.createElement("span");
  group.classList.add("roll-link-group", "bb-lore-check");
  group.dataset.source = source.uuid;
  if ( config.secret ) group.dataset.secrets = config.secrets.join(",");
  else if ( lorePage ) group.dataset.lorePage = lorePage.uuid;
  if ( config.skill ) group.dataset.skill = config.skill;
  else group.dataset.ability = config.ability;
  group.dataset.dc = config.dc;
  if ( config.adv.length ) group.dataset.adv = config.adv.join(",");
  if ( config.hideDC ) group.dataset.hideDc = "true";

  const link = document.createElement("a");
  link.classList.add("roll-link", "bb-lore-roll");
  link.dataset.bbAction = "roll";
  link.innerHTML = '<i class="fa-solid fa-book-open-reader" inert></i>';
  link.append(match.groups.label ?? checkLabel(config));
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
    group.append(gmButton("post", "fa-solid fa-comment-dots", L("Tooltip.Post")));
    if ( lorePage ) group.append(gmButton("open", "fa-solid fa-eye", L("Tooltip.Open")));
    group.append(gmButton("share", "fa-solid fa-users", L("Tooltip.Share")));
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
      group.append(chip("bb-pass", "fa-solid fa-eye", name, "hide", { userId: user.id }, passed
        ? L("Tooltip.KnownPassed", { name, check: passed.check ?? checkName(config), total: passed.total })
        : L("Tooltip.KnownShared", { name })));
    }
    for ( const [actorId, t] of Object.entries(tries) ) {
      if ( t.success ) continue;
      group.append(chip("bb-fail", "fa-solid fa-lock", t.name, "unlock", { actorId, check },
        L("Tooltip.Unlock", { name: t.name, check: t.check ?? checkName(config), total: t.total })));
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

function gmButton(action, icon, tooltip) {
  const a = document.createElement("a");
  a.className = "bb-lore-gm";
  a.dataset.bbAction = action;
  a.dataset.tooltip = tooltip;
  a.setAttribute("aria-label", tooltip);
  a.innerHTML = `<i class="${icon}" inert></i>`;
  return a;
}

function chip(cls, icon, text, action, data, tooltip) {
  const a = document.createElement("a");
  a.className = `bb-lore-try ${cls}`;
  a.dataset.bbAction = action;
  Object.assign(a.dataset, data);
  a.dataset.tooltip = tooltip;
  a.innerHTML = `<i class="${icon}" inert></i>`;
  a.append(text);
  return a;
}

function onRenderLoreCheck(element) {
  for ( const button of element.querySelectorAll("[data-bb-action]") ) {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      onAction(event, button.dataset.bbAction, button.closest(".bb-lore-check"), button);
    });
  }
}

async function onAction(event, action, group, button) {
  const source = await fromUuid(group.dataset.source);
  const secrets = group.dataset.secrets?.split(",") ?? [];
  const lorePage = group.dataset.lorePage ? await fromUuid(group.dataset.lorePage) : null;
  if ( !source || (!lorePage && !secrets.length) ) return ui.notifications.warn(L("Warn.Missing"));
  const key = secrets[0] ?? lorePage.id;

  switch ( action ) {
    case "open": return openPage(lorePage);
    case "post": return postRequest(group, { source, lorePage, secrets });
    case "share": {
      const ok = await foundry.applications.api.DialogV2.confirm({
        window: { title: L("ShareDialog.Title"), icon: "fa-solid fa-users" },
        content: `<p>${L("ShareDialog.Manual")}</p>`,
        yes: { label: L("ShareDialog.Yes"), icon: "fa-solid fa-users" },
        no: { label: L("ShareDialog.No") },
        rejectClose: false
      });
      if ( !ok ) return;
      const party = partyUsers();
      if ( !party.length ) return ui.notifications.warn(L("Warn.NoParty"));
      await grant({ source, lorePage, secrets }, party);
      return ui.notifications.info(L("Notify.Shared"));
    }
    case "hide": {
      const user = game.users.get(button.dataset.userId);
      if ( !user ) return;
      const tries = loreTries(source, key);
      const name = knownName(user, tries);
      if ( secrets.length ) {
        const revealed = revealedSecrets(source);
        const update = {};
        for ( const id of secrets ) update[`flags.${MODULE}.revealed.${id}`] = (revealed[id] ?? []).filter(u => u !== user.id);
        await source.update(update);
      } else {
        const ownership = { ...lorePage.ownership };
        delete ownership[user.id];
        await lorePage.update({ ownership }, { diff: false, recursive: false });
      }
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
    case "roll":
      if ( button.disabled ) return;
      button.disabled = true;
      try { return await rollCheck(event, group, { source, lorePage, secrets, key }); }
      finally { button.disabled = false; }
  }
}

async function rollCheck(event, group, { source, lorePage, secrets, key, messageId }) {
  if ( !game.user.isGM ) {
    if ( lorePage?.testUserPermission(game.user, OBSERVER()) ) return openPage(lorePage);
    if ( secrets.length && knowsSecret(source, secrets) ) {
      const root = group.closest(".journal-entry-page, .application") ?? document;
      const first = secrets.map(id => root.querySelector(`section.secret.revealed#${CSS.escape(id)}`)).find(s => s);
      if ( first ) return first.scrollIntoView({ behavior: "smooth", block: "center" });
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

  const { skill, ability } = group.dataset;
  const tries = checkTries(source, key, skill ?? ability);
  const dc = Number(group.dataset.dc);
  const adv = group.dataset.adv?.split(",") ?? [];
  const message = game.settings.get(MODULE, "privateRolls") ? { rollMode: privateMode() } : {};
  for ( const actor of actors ) {
    if ( isLocked(tries[actor.id]) ) {
      ui.notifications.warn(game.user.isGM ? L("Warn.Locked", { name: actor.name }) : L("Tooltip.Locked"));
      continue;
    }
    const config = { event };
    if ( !group.dataset.hideDc ) config.target = dc;
    if ( advantageSource(actor, adv) ) config.advantage = true;
    const rolls = skill
      ? await actor.rollSkill({ ...config, skill }, {}, message)
      : await actor.rollAbilityCheck({ ...config, ability }, {}, message);
    const roll = rolls?.[0];
    if ( !roll ) continue;
    const success = roll.total >= dc;
    let note;
    if ( game.user.isGM ) note = success ? "Notify.Pass" : "Notify.Fail";
    else if ( success ) note = messageId ? "Notify.YouPassChat" : lorePage ? "Notify.YouPassPage" : "Notify.YouPassSecret";
    else note = "Notify.YouFail";
    ui.notifications.info(L(note, { name: actor.name }));

    const request = {
      action: "record",
      userId: game.user.id,
      actorUuid: actor.uuid,
      sourceUuid: source.uuid,
      pageUuid: lorePage?.uuid ?? null,
      secret: secrets[0] ?? null,
      skill: skill ?? null,
      ability: ability ?? null,
      total: roll.total,
      messageId: messageId ?? null
    };
    if ( game.users.activeGM.isSelf ) await handleRequest(request);
    else game.socket.emit(SOCKET, request);
  }
}

async function handleRequest(data) {
  if ( data?.action !== "record" ) return;
  const user = game.users.get(data.userId);
  const actor = await fromUuid(data.actorUuid);
  const source = await fromUuid(data.sourceUuid);
  const lorePage = data.pageUuid ? await fromUuid(data.pageUuid) : null;
  if ( !user || !(actor instanceof Actor) || (source?.documentName !== "JournalEntryPage") ) return;
  if ( !lorePage && !data.secret ) return;
  if ( !actor.testUserPermission(user, "OWNER") ) return;
  if ( !source.testUserPermission(user, OBSERVER()) && !postedFor(data, source) ) return;
  const found = findCheck(source, { secret: data.secret, pageUuid: lorePage?.uuid, skill: data.skill, ability: data.ability });
  if ( !found ) return;
  const total = Number(data.total);
  if ( !Number.isFinite(total) ) return;
  const { config } = found;
  const success = total >= config.dc;

  const lore = config.secret ?? lorePage.id;
  const path = `attempts.${lore}.${checkKeyOf(config)}.${actor.id}`;
  const previous = source.getFlag(MODULE, path);
  if ( isLocked(previous) ) return;
  if ( !previous?.success || (total > previous.total) ) {
    await source.setFlag(MODULE, path, {
      name: actor.name, check: checkName(config), success, total, userId: user.id, time: Date.now()
    });
  }
  if ( !success ) return;

  const users = new Set(playerOwners(actor));
  if ( !user.isGM ) users.add(user);
  const secrets = tiersOf(config).filter(t => total >= t.dc).map(t => t.id);
  await grant({ source, lorePage, secrets }, [...users]);

  if ( users.size && (game.settings.get(MODULE, "chatCard") || data.messageId) ) {
    await postChatCard(actor, { source, lorePage, secrets }, [...users]);
  }

  if ( game.settings.get(MODULE, "offerShare") ) {
    const offer = {
      action: "offerShare", sourceUuid: source.uuid, pageUuid: lorePage?.uuid ?? null, secret: config.secret ?? null,
      skill: config.skill ?? null, ability: config.ability ?? null, actorId: actor.id
    };
    game.socket.emit(SOCKET, offer);
    offerShare(offer);
  }
}

async function onRestUnlock(data) {
  if ( !game.settings.get(MODULE, "unlockLongRest") ) return;
  const user = game.users.get(data?.userId);
  const actor = await fromUuid(data?.actorUuid ?? "");
  if ( !user || !(actor instanceof Actor) || !actor.testUserPermission(user, "OWNER") ) return;
  await unlockActor(actor);
}

async function unlockActor(actor) {
  let count = 0;
  for ( const entry of game.journal ) {
    for ( const page of entry.pages ) {
      for ( const [lore, checks] of Object.entries(page.getFlag(MODULE, "attempts") ?? {}) ) {
        for ( const [check, tries] of Object.entries(checks ?? {}) ) {
          const t = tries?.[actor.id];
          if ( !t || t.success ) continue;
          await page.unsetFlag(MODULE, `attempts.${lore}.${check}.${actor.id}`);
          count++;
        }
      }
    }
  }
  if ( count ) ui.notifications.info(L("Notify.Unlocked", { name: actor.name }));
}

function postedFor(data, source) {
  const message = game.messages.get(data.messageId ?? "");
  const request = message?.author?.isGM ? message.getFlag(MODULE, "request") : null;
  if ( request?.sourceUuid !== source.uuid ) return false;
  return (request.skill === data.skill) && (request.ability === data.ability)
    && ((request.secrets?.[0] ?? null) === data.secret) && (request.pageUuid === data.pageUuid);
}

function secretText(page, ids) {
  const template = document.createElement("template");
  template.innerHTML = page.text?.content ?? "";
  return ids.map(id => template.content.querySelector(`section.secret#${CSS.escape(id)}`)?.innerHTML ?? "").join("");
}

async function postChatCard(actor, { source, lorePage, secrets=[] }, users) {
  const target = lorePage ?? source;
  const canOpen = users.every(u => target.testUserPermission(u, OBSERVER()));
  const link = canOpen ? `<p>@UUID[${target.uuid}]{${esc(target.name).replace(/[{}]/g, "")}}</p>` : "";
  const text = secrets.length ? secretText(source, secrets) : "";
  const details = text ? `<details class="bb-lore-text"><summary>${L("Chat.ShowLore")}</summary>${text}</details>` : "";
  await ChatMessage.implementation.create({
    content: `<div class="bb-lore-card">
      <p><i class="fa-solid fa-book-open-reader" inert></i> ${L("Chat.Recalled", { name: esc(actor.name) })}</p>
      ${link}${details}
    </div>`,
    speaker: ChatMessage.implementation.getSpeaker({ actor }),
    whisper: users.map(u => u.id)
  });
}

async function postRequest(group, { source, lorePage, secrets }) {
  const { skill, ability, dc, adv, hideDc } = group.dataset;
  const config = { skill, ability, dc: Number(dc), hideDC: !!hideDc };
  const label = group.querySelector(".bb-lore-roll")?.textContent.trim() || checkLabel(config);
  const shown = hideDc && (label === checkLabel(config, { player: false })) ? checkLabel(config, { player: true }) : label;
  const prompt = await foundry.applications.api.DialogV2.prompt({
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
  if ( prompt === null || prompt === undefined ) return;
  await ChatMessage.implementation.create({
    content: `<div class="bb-lore-card bb-lore-request">
      <p class="bb-lore-request-title"><i class="fa-solid fa-book-open-reader" inert></i> <strong>${esc(shown)}</strong></p>
      ${prompt ? `<p class="bb-lore-request-prompt">${esc(prompt)}</p>` : ""}
      <button type="button" data-bb-request><i class="fa-solid fa-dice-d20" inert></i> ${L("PostDialog.Roll", { check: esc(checkName(config)) })}</button>
    </div>`,
    speaker: ChatMessage.implementation.getSpeaker({ user: game.user }),
    flags: { [MODULE]: { request: {
      sourceUuid: source.uuid, pageUuid: lorePage?.uuid ?? null, secrets, skill: skill ?? null, ability: ability ?? null,
      dc: Number(dc), adv: adv ? adv.split(",") : [], hideDC: !!hideDc
    } } }
  });
}

async function rollFromCard(event, message, button) {
  const request = message.getFlag(MODULE, "request");
  if ( !message.author?.isGM || !request ) return;
  const source = await fromUuid(request.sourceUuid ?? "");
  const lorePage = request.pageUuid ? await fromUuid(request.pageUuid) : null;
  const secrets = request.secrets ?? [];
  if ( !source || (!lorePage && !secrets.length) ) return ui.notifications.warn(L("Warn.Missing"));
  const group = document.createElement("span");
  if ( request.skill ) group.dataset.skill = request.skill;
  if ( request.ability ) group.dataset.ability = request.ability;
  group.dataset.dc = request.dc;
  if ( request.adv?.length ) group.dataset.adv = request.adv.join(",");
  if ( request.hideDC ) group.dataset.hideDc = "true";
  button.disabled = true;
  try {
    await rollCheck(event, group, { source, lorePage, secrets, key: secrets[0] ?? lorePage.id, messageId: message.id });
  } finally { button.disabled = false; }
}

async function offerShare(data) {
  const source = await fromUuid(data.sourceUuid ?? "");
  const lorePage = data.pageUuid ? await fromUuid(data.pageUuid) : null;
  if ( source?.documentName !== "JournalEntryPage" ) return;
  const found = findCheck(source, { secret: data.secret, pageUuid: lorePage?.uuid, skill: data.skill, ability: data.ability });
  if ( !found ) return;
  const { config, label } = found;
  const lore = config.secret ?? lorePage?.id;
  const passed = source.getFlag(MODULE, `attempts.${lore}.${checkKeyOf(config)}.${data.actorId}`);
  if ( !passed?.success || !partyUsers().length ) return;

  const share = await foundry.applications.api.DialogV2.confirm({
    window: { title: L("ShareDialog.Title"), icon: "fa-solid fa-book-open-reader" },
    content: `<p>${L("ShareDialog.Body", {
      name: esc(passed.name), check: esc(label ?? checkLabel(config)), topic: esc(lorePage?.name ?? source.name)
    })}</p>`,
    yes: { label: L("ShareDialog.Yes"), icon: "fa-solid fa-users" },
    no: { label: L("ShareDialog.No") },
    rejectClose: false
  });
  if ( !share ) return;
  const secrets = tiersOf(config).filter(t => passed.total >= t.dc).map(t => t.id);
  await grant({ source, lorePage, secrets }, partyUsers());
  ui.notifications.info(L("Notify.Shared"));
}

class LoreTracker extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "bb-lore-tracker",
    classes: ["bb-lore-tracker"],
    window: { title: "BBLORE.Tracker.Title", icon: "fa-solid fa-book-open-reader", resizable: true },
    position: { width: 720, height: 600 },
    actions: {
      openPage: LoreTracker.#onOpenPage,
      refresh: LoreTracker.#onRefresh
    }
  };

  static open() {
    const existing = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    return (existing ?? new this()).render({ force: true });
  }

  static async #onOpenPage(event, target) {
    const page = await fromUuid(target.dataset.uuid);
    if ( page ) openPage(page);
  }

  static #onRefresh() {
    this.render();
  }

  static collect() {
    const journals = [];
    for ( const entry of game.journal.contents.sort((a, b) => a.name.localeCompare(b.name)) ) {
      const rows = [];
      for ( const page of entry.pages.contents.sort((a, b) => a.sort - b.sort) ) {
        for ( const { config, label } of checksOn(page) ) {
          const lorePage = config.secret ? null : resolvePage(config.page, page);
          const lore = config.secret ?? lorePage?.id;
          const tries = lore ? loreTries(page, lore) : [];
          rows.push({
            page,
            label: label ?? checkLabel(config),
            dcs: config.dcs.join(", "),
            lore: config.secret ? L("Tracker.SecretLore", { count: config.secrets.length }) : (lorePage?.name ?? L("Tracker.Missing")),
            known: knownUsers({ source: page, lorePage, secrets: config.secrets }).map(u => knownName(u, tries)),
            failed: Object.values(lore ? checkTries(page, lore, checkKeyOf(config)) : {}).filter(t => !t.success).map(t => t.name)
          });
        }
      }
      if ( rows.length ) journals.push({ entry, rows });
    }
    return journals;
  }

  async _renderHTML() {
    const journals = LoreTracker.collect();
    if ( !journals.length ) return `<p class="bb-lore-empty">${L("Tracker.Empty")}</p>`;
    const list = names => names.length ? esc(game.i18n.getListFormatter().format(names)) : "&mdash;";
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
            <td class="bb-pass-list">${list(r.known)}</td>
            <td class="bb-fail-list">${list(r.failed)}</td>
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

function editedPage(menu) {
  const el = menu.view.dom.closest(".application, .app");
  const app = el ? (foundry.applications.instances.get(el.id) ?? ui.windows[el.dataset.appid]) : null;
  const doc = app?.document ?? app?.object;
  if ( doc?.documentName === "JournalEntryPage" ) return doc;
  if ( doc?.documentName === "JournalEntry" ) return doc.pages.get(app.pageId ?? app._pageId) ?? null;
  return null;
}

const ADVANTAGE_TYPES = ["background", "class", "subclass", "race"];

async function advantageOptions() {
  const groups = Object.fromEntries(ADVANTAGE_TYPES.map(t => [t, new Map()]));
  const add = (type, name, identifier) => {
    const id = identifier || name.slugify({ strict: true });
    if ( id && !groups[type].has(id) ) groups[type].set(id, name);
  };
  for ( const item of game.items ) {
    if ( ADVANTAGE_TYPES.includes(item.type) ) add(item.type, item.name, item.system.identifier);
  }
  for ( const pack of game.packs.filter(p => p.documentName === "Item") ) {
    const index = await pack.getIndex({ fields: ["system.identifier"] });
    for ( const e of index ) if ( ADVANTAGE_TYPES.includes(e.type) ) add(e.type, e.name, e.system?.identifier);
  }
  return ADVANTAGE_TYPES.map(type => ({
    label: game.i18n.localize(`TYPES.Item.${type}Pl`),
    options: [...groups[type]].sort((a, b) => a[1].localeCompare(b[1]))
  })).filter(g => g.options.length);
}

async function insertLoreCheck(menu) {
  const page = editedPage(menu);
  const advGroups = (await advantageOptions()).map(g => `<optgroup label="${esc(g.label)}">${
    g.options.map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join("")}</optgroup>`).join("");
  const option = (value, label, selected) => `<option value="${value}"${selected ? " selected" : ""}>${esc(label)}</option>`;
  const skills = Object.entries(CONFIG.DND5E.skills)
    .sort((a, b) => a[1].label.localeCompare(b[1].label))
    .map(([k, s]) => option(`skill:${k}`, s.label, k === "his")).join("");
  const abilities = Object.entries(CONFIG.DND5E.abilities)
    .map(([k, a]) => option(`ability:${k}`, a.label)).join("");
  const pages = (page?.parent.pages.contents ?? [])
    .filter(p => p !== page).sort((a, b) => a.sort - b.sort)
    .map(p => option(p.id, p.name)).join("");

  const content = `
    <div class="form-group">
      <label>${L("Insert.Check")}</label>
      <select name="check"><optgroup label="${L("Insert.Skills")}">${skills}</optgroup>
        <optgroup label="${L("Insert.Abilities")}">${abilities}</optgroup></select>
    </div>
    <div class="form-group">
      <label>${L("Insert.DC")}</label>
      <input type="text" name="dc" value="15" inputmode="numeric">
    </div>
    <p class="hint bb-lore-secret-hint">${L("Insert.DCHint")}</p>
    <div class="form-group">
      <label>${L("Insert.HideDC")}</label>
      <input type="checkbox" name="hideDC">
    </div>
    <div class="form-group">
      <label>${L("Insert.Type")}</label>
      <select name="type">
        ${option("secret", L("Insert.TypeSecret"), true)}
        ${option("page", L("Insert.TypePage"))}
      </select>
    </div>
    <div class="bb-lore-page-fields">
      <div class="form-group">
        <label>${L("Insert.Page")}</label>
        <select name="pageId"><option value=""></option>${pages}</select>
      </div>
      <div class="form-group">
        <label>${L("Insert.Uuid")}</label>
        <input type="text" name="uuid" placeholder="JournalEntry.xxxx.JournalEntryPage.xxxx">
      </div>
      <div class="form-group">
        <label>${L("Insert.Hide")}</label>
        <input type="checkbox" name="hide" checked>
      </div>
      <p class="hint">${L("Insert.PageHint")}</p>
    </div>
    ${advGroups ? `<div class="form-group">
      <label>${L("Insert.Adv")}</label>
      <multi-select name="adv">${advGroups}</multi-select>
    </div>
    <p class="hint">${L("Insert.AdvHint")}</p>` : ""}
    <div class="form-group">
      <label>${L("Insert.Label")}</label>
      <input type="text" name="label" placeholder="${L("Insert.LabelHint")}">
    </div>
    <p class="hint bb-lore-secret-hint">${L("Insert.Hint")}</p>`;

  const data = await foundry.applications.api.DialogV2.prompt({
    window: { title: L("Insert.Title"), icon: "fa-solid fa-book-open-reader" },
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
  const picked = Array.isArray(data.adv) ? data.adv : String(data.adv ?? "").split(",");
  const adv = [...new Set(picked.map(s => String(s).trim()).filter(Boolean))];
  const advText = (adv.length ? ` adv=${adv.join(",")}` : "") + (data.hideDC ? " hidedc" : "");
  const label = data.label?.trim() ? `{${data.label.trim().replace(/[{}]/g, "")}}` : "";
  const { state } = menu.view;
  const schema = state.schema;
  let tr = state.tr;
  const before = state.selection.$from.nodeBefore;
  const pad = (before?.isText && !/\s$/.test(before.text)) ? " " : "";

  if ( data.type === "page" ) {
    let ref = data.uuid?.trim().replace(/^@UUID\[|\](\{.*\})?$/g, "") || data.pageId;
    if ( !ref ) return ui.notifications.warn(L("Insert.NoPage"));
    const target = resolvePage(ref, page);
    if ( !target ) return ui.notifications.warn(L("Warn.Missing"));
    ref = (target.parent === page?.parent) ? target.id : target.uuid;
    if ( data.hide && (target.ownership.default !== CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE) ) {
      await target.update({ "ownership.default": CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE });
    }
    tr = tr.replaceSelectionWith(schema.text(`${pad}@LoreCheck[${checkKey} dc=${dcs[0]} page=${ref}${advText}]${label}`), false);
    return menu.view.dispatch(tr.scrollIntoView());
  }

  const ids = dcs.map(() => `secret-${foundry.utils.randomID()}`);
  tr = tr.replaceSelectionWith(schema.text(
    `${pad}@LoreCheck[${checkKey} dc=${dcs.join(",")} secret=${ids.join(",")}${advText}]${label}`), false);
  const name = checkName({ [kind]: checkKey });
  const blocks = ids.map((id, i) => schema.nodes.secret.create({
    id, classes: "bb-lore-block",
    _preserve: { "data-lore-check": L("LoreTag", { label: L("Label", { check: name, dc: dcs[i] }) }) }
  }, schema.nodes.paragraph.create(null, schema.text(
    dcs.length > 1 ? L("Insert.SecretTierText", { dc: dcs[i] }) : L("Insert.SecretText")))));
  const $pos = tr.selection.$to;
  let at = $pos.depth ? $pos.after(1) : $pos.pos;
  for ( let d = $pos.depth; d > 0; d-- ) {
    const parent = $pos.node(d - 1);
    const index = $pos.indexAfter(d - 1);
    if ( parent.canReplaceWith(index, index, schema.nodes.secret) ) { at = $pos.after(d); break; }
  }
  tr = tr.insert(at, blocks);
  menu.view.dispatch(tr.scrollIntoView());
}
