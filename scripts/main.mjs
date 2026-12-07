// Bardbarian's Lore Checks
// Usage: @LoreCheck[his dc=15 page=<page id or UUID>]{Label} or @LoreCheck[his dc=15 secret=<id>]{Label}

const MODULE = "bardbarian-lore-checks";
const SOCKET = `module.${MODULE}`;
const L = (key, data) => data ? game.i18n.format(`BBLORE.${key}`, data) : game.i18n.localize(`BBLORE.${key}`);
const OBSERVER = () => CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER;

Hooks.once("init", () => {
  game.settings.register(MODULE, "lockFailed", {
    name: "BBLORE.Settings.Lock.Name",
    hint: "BBLORE.Settings.Lock.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE, "offerShare", {
    name: "BBLORE.Settings.Share.Name",
    hint: "BBLORE.Settings.Share.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  CONFIG.TextEditor.enrichers.push({
    id: `${MODULE}.lore-check`,
    pattern: /@LoreCheck\[(?<config>[^\]]+)](?:{(?<label>[^}]+)})?/gi,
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
  });
  game.modules.get(MODULE).api = { handleRequest, partyUsers };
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

function revealedSecrets(page) {
  return page?.getFlag?.(MODULE, "revealed") ?? {};
}

function secretKnown(page, secretId, user=game.user) {
  return (revealedSecrets(page)[secretId] ?? []).includes(user.id);
}

function checkKeyOf(config) {
  return config.skill ?? config.ability;
}

function checkTries(source, lore, check) {
  const tries = source.getFlag(MODULE, `attempts.${lore}.${check}`) ?? {};
  return (tries && !("name" in tries)) ? tries : {};
}

function loreTries(source, lore) {
  const out = [];
  for ( const [k, v] of Object.entries(source.getFlag(MODULE, `attempts.${lore}`) ?? {}) ) {
    if ( !v ) continue;
    if ( "name" in v ) { out.push({ ...v, path: `attempts.${lore}.${k}` }); continue; }
    for ( const [actorId, t] of Object.entries(v) ) if ( t ) out.push({ ...t, path: `attempts.${lore}.${k}.${actorId}` });
  }
  return out;
}

function revealOwnSecrets(content, options) {
  const page = options.relativeTo;
  if ( !content || (page?.documentName !== "JournalEntryPage") ) return content;
  const checks = new Map();
  for ( const m of String(content).matchAll(/@LoreCheck\[(?<config>[^\]]+)]/gi) ) {
    const config = parseConfig(m.groups.config);
    if ( !config.secret ) continue;
    const labels = checks.get(config.secret) ?? [];
    labels.push(L("Label", { check: checkName(config), dc: config.dc }));
    checks.set(config.secret, labels);
  }
  if ( !checks.size ) return content;
  const unlocked = options.secrets ? [] : Object.entries(revealedSecrets(page))
    .filter(([, users]) => users?.includes(game.user.id)).map(([id]) => id);

  const div = document.createElement("template");
  div.innerHTML = String(content);
  for ( const [id, labels] of checks ) {
    const section = div.content.querySelector(`section.secret#${CSS.escape(id)}`);
    if ( !section ) continue;
    section.classList.add("bb-lore-answer");
    const label = game.i18n.getListFormatter({ type: "disjunction" }).format([...new Set(labels)]);
    section.dataset.loreCheck = L("AnswerTag", { label });
    if ( game.user.isGM ) {
      const tries = loreTries(page, id);
      const known = knownUsers({ source: page, secret: id }).map(u => knownName(u, tries));
      section.dataset.loreKnown = known.length
        ? L("KnownBy", { list: game.i18n.getListFormatter().format(known) }) : L("KnownByNone");
    }
    if ( unlocked.includes(id) ) section.classList.add("revealed", "bb-lore-recalled");
  }
  return div.innerHTML;
}

function parseConfig(text) {
  const config = { values: [] };
  for ( const part of text.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [] ) {
    const [key, value] = part.split("=");
    if ( value === undefined ) config.values.push(key.replace(/(^"|"$)/g, ""));
    else config[key.toLowerCase()] = value.replace(/(^"|"$)/g, "");
  }
  const lookup = CONFIG.DND5E.enrichmentLookup;
  for ( const value of config.values ) {
    const slug = value.slugify({ strict: true });
    if ( value in CONFIG.DND5E.skills ) config.skill = value;
    else if ( value in CONFIG.DND5E.abilities ) config.ability = value;
    else if ( slug in lookup.skills ) config.skill = lookup.skills[slug].key ?? slug;
    else if ( slug in lookup.abilities ) config.ability = lookup.abilities[slug].key ?? slug;
    else if ( Number.isNumeric(value) ) config.dc = Number(value);
  }
  if ( config.skill && !(config.skill in CONFIG.DND5E.skills) ) {
    const slug = config.skill.slugify({ strict: true });
    config.skill = lookup.skills[slug]?.key ?? slug;
  }
  if ( config.ability && !(config.ability in CONFIG.DND5E.abilities) ) {
    const slug = config.ability.slugify({ strict: true });
    config.ability = lookup.abilities[slug]?.key ?? slug;
  }
  if ( config.dc !== undefined ) config.dc = Number(config.dc);
  return config;
}

function resolveAnswer(ref, relativeTo) {
  if ( !ref ) return null;
  if ( ref.includes(".") ) return fromUuidSync(ref, { relative: relativeTo, strict: false });
  const entry = relativeTo?.documentName === "JournalEntryPage" ? relativeTo.parent
    : relativeTo?.documentName === "JournalEntry" ? relativeTo : null;
  return entry?.pages.get(ref) ?? entry?.pages.getName(ref) ?? null;
}

function checkName(config) {
  return config.skill ? CONFIG.DND5E.skills[config.skill]?.label : CONFIG.DND5E.abilities[config.ability]?.label;
}

function answerTag(config) {
  return L("AnswerTag", { label: L("Label", { check: checkName(config), dc: config.dc }) });
}

function findCheck(source, { secret, answerUuid, skill, ability }) {
  const content = source?.text?.content ?? "";
  for ( const m of content.matchAll(/@LoreCheck\[(?<config>[^\]]+)](?:{(?<label>[^}]+)})?/gi) ) {
    const config = parseConfig(m.groups.config);
    if ( !Number.isNumeric(config.dc) ) continue;
    if ( (skill || ability) && ((config.skill ?? null) !== (skill ?? null)
      || (config.ability ?? null) !== (ability ?? null)) ) continue;
    if ( secret && (config.secret === secret) ) return { config, label: m.groups.label };
    if ( answerUuid && config.page && (resolveAnswer(config.page, source)?.uuid === answerUuid) ) {
      return { config, label: m.groups.label };
    }
  }
  return null;
}

async function enrichLoreCheck(match, options) {
  const config = parseConfig(match.groups.config);
  const source = options.relativeTo;
  const validCheck = (config.skill in CONFIG.DND5E.skills) || (config.ability in CONFIG.DND5E.abilities);
  if ( !validCheck || !Number.isNumeric(config.dc) || (source?.documentName !== "JournalEntryPage")
    || (!config.page && !config.secret) ) {
    console.warn(`${MODULE} | Could not build lore check from "${match[0]}".`);
    return null;
  }

  const answer = config.secret ? null : resolveAnswer(config.page, source);
  const key = config.secret ?? answer?.id;

  const group = document.createElement("span");
  group.classList.add("roll-link-group", "bb-lore-check");
  group.dataset.source = source.uuid;
  if ( config.secret ) group.dataset.secret = config.secret;
  else if ( answer ) group.dataset.answer = answer.uuid;
  if ( config.skill ) group.dataset.skill = config.skill;
  else group.dataset.ability = config.ability;
  group.dataset.dc = config.dc;

  const link = document.createElement("a");
  link.classList.add("roll-link", "bb-lore-roll");
  link.dataset.bbAction = "roll";
  link.innerHTML = '<i class="fa-solid fa-book-open-reader" inert></i>';
  link.append(match.groups.label ?? L("Label", { check: checkName(config), dc: config.dc }));
  group.append(link);

  if ( !key ) {
    group.classList.add("bb-missing");
    link.dataset.tooltip = L("Warn.Missing");
    return group;
  }

  const check = checkKeyOf(config);
  const tries = checkTries(source, key, check);

  if ( game.user.isGM ) {
    const allTries = loreTries(source, key);
    link.dataset.tooltip = L("Tooltip.RollGM");
    if ( answer ) group.append(gmButton("open", "fa-solid fa-eye", L("Tooltip.Open")));
    group.append(gmButton("share", "fa-solid fa-users", L("Tooltip.Share")));
    if ( answer && playersCanSee(answer) ) {
      const warn = document.createElement("i");
      warn.className = "fa-solid fa-triangle-exclamation bb-lore-warn";
      warn.dataset.tooltip = L("Tooltip.Visible");
      group.append(warn);
    }
    for ( const user of knownUsers({ source, answer, secret: config.secret }) ) {
      const passed = allTries.find(t => t.success && (t.userId === user.id));
      const name = knownName(user, allTries);
      const chip = document.createElement("a");
      chip.className = "bb-lore-try bb-pass";
      chip.dataset.bbAction = "hide";
      chip.dataset.userId = user.id;
      chip.innerHTML = '<i class="fa-solid fa-eye" inert></i>';
      chip.append(name);
      chip.dataset.tooltip = passed
        ? L("Tooltip.KnownPassed", { name, check: passed.check ?? checkName(config), total: passed.total })
        : L("Tooltip.KnownShared", { name });
      group.append(chip);
    }
    for ( const [actorId, t] of Object.entries(tries) ) {
      if ( t.success ) continue;
      const chip = document.createElement("a");
      chip.className = "bb-lore-try bb-fail";
      chip.dataset.actorId = actorId;
      chip.dataset.check = check;
      chip.innerHTML = '<i class="fa-solid fa-lock" inert></i>';
      chip.append(t.name);
      chip.dataset.bbAction = "unlock";
      chip.dataset.tooltip = L("Tooltip.Unlock", { name: t.name, check: t.check ?? checkName(config), total: t.total });
      group.append(chip);
    }
    return group;
  }

  const actor = playerActor();
  const known = answer ? answer.testUserPermission(game.user, OBSERVER()) : secretKnown(source, key);
  if ( known ) {
    group.classList.add("bb-known");
    link.dataset.tooltip = L(answer ? "Tooltip.Known" : "Tooltip.KnownSecret");
  } else if ( actor && isLocked(tries[actor.id]) ) {
    group.classList.add("bb-locked");
    link.dataset.tooltip = L("Tooltip.Locked");
  } else link.dataset.tooltip = L("Tooltip.Roll");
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

function onRenderLoreCheck(element) {
  for ( const button of element.querySelectorAll("[data-bb-action]") ) {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      onAction(event, button.dataset.bbAction, button.closest(".bb-lore-check"), button);
    });
  }
}

function isLocked(entry) {
  return !!entry && !entry.success && game.settings.get(MODULE, "lockFailed");
}

function playersCanSee(page) {
  let level = page.ownership.default;
  if ( level === CONST.DOCUMENT_OWNERSHIP_LEVELS.INHERIT ) level = page.parent.ownership.default;
  return level >= OBSERVER();
}

function playerActor() {
  return game.user.character ?? canvas?.tokens?.controlled.find(t => t.actor?.isOwner)?.actor ?? null;
}

function knownUsers({ source, answer, secret }) {
  const players = game.users.filter(u => !u.isGM);
  if ( secret ) {
    const ids = revealedSecrets(source)[secret] ?? [];
    return players.filter(u => ids.includes(u.id));
  }
  return answer ? players.filter(u => answer.testUserPermission(u, OBSERVER())) : [];
}

function knownName(user, tries={}) {
  const passed = Object.values(tries).find(t => t.success && (t.userId === user.id));
  return passed?.name ?? user.character?.name ?? user.name;
}

function playerOwners(actor) {
  return game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER"));
}

function partyUsers() {
  return game.users.filter(u => !u.isGM && u.character);
}

function openPage(page) {
  const entry = page.parent;
  if ( !entry.visible && page.testUserPermission(game.user, OBSERVER()) ) entry._temporaryObserver = true;
  const sheet = entry.sheet;
  if ( sheet instanceof foundry.applications.api.ApplicationV2 ) sheet.render({ force: true, pageId: page.id });
  else sheet.render(true, { pageId: page.id });
}

async function grant({ source, answer, secret }, users) {
  if ( secret ) {
    const current = revealedSecrets(source)[secret] ?? [];
    const ids = [...new Set([...current, ...users.map(u => u.id)])];
    if ( ids.length !== current.length ) await source.setFlag(MODULE, `revealed.${secret}`, ids);
    return;
  }
  const level = OBSERVER();
  const update = {};
  for ( const user of users ) {
    if ( (answer.ownership[user.id] ?? -Infinity) < level ) update[`ownership.${user.id}`] = level;
  }
  if ( !foundry.utils.isEmpty(update) ) await answer.update(update);
}

async function onAction(event, action, group, button) {
  const source = await fromUuid(group.dataset.source);
  const secret = group.dataset.secret;
  const answer = group.dataset.answer ? await fromUuid(group.dataset.answer) : null;
  if ( !source || (!answer && !secret) ) return ui.notifications.warn(L("Warn.Missing"));
  const key = secret ?? answer.id;

  switch ( action ) {
    case "open": return openPage(answer);
    case "share": {
      const ok = await foundry.applications.api.DialogV2.confirm({
        window: { title: L("ShareDialog.Title"), icon: "fa-solid fa-users" },
        content: `<p>${L("ShareDialog.Manual")}</p>`,
        yes: { label: L("ShareDialog.Yes"), icon: "fa-solid fa-users" },
        no: { label: L("ShareDialog.No") },
        rejectClose: false
      });
      if ( !ok ) return;
      await grant({ source, answer, secret }, partyUsers());
      return ui.notifications.info(L("Notify.Shared"));
    }
    case "hide": {
      const user = game.users.get(button.dataset.userId);
      if ( !user ) return;
      if ( secret ) {
        const ids = (revealedSecrets(source)[secret] ?? []).filter(id => id !== user.id);
        await source.setFlag(MODULE, `revealed.${secret}`, ids);
      }
      else {
        const ownership = { ...answer.ownership };
        delete ownership[user.id];
        await answer.update({ ownership }, { diff: false, recursive: false });
      }
      const tries = loreTries(source, key);
      const name = knownName(user, tries);
      for ( const t of tries ) {
        if ( t.success && (t.userId === user.id) ) await source.unsetFlag(MODULE, t.path);
      }
      if ( answer && answer.testUserPermission(user, OBSERVER()) ) ui.notifications.warn(L("Warn.StillVisible", { name }));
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
      try { return await rollCheck(event, group, { source, answer, secret, key }); }
      finally { button.disabled = false; }
  }
}

async function rollCheck(event, group, { source, answer, secret, key }) {
  if ( !game.user.isGM ) {
    if ( answer?.testUserPermission(game.user, OBSERVER()) ) return openPage(answer);
    if ( secret && secretKnown(source, secret) ) {
      const root = group.closest(".journal-entry-page, .application") ?? document;
      return root.querySelector(`section.secret#${CSS.escape(secret)}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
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

  const tries = checkTries(source, key, group.dataset.skill ?? group.dataset.ability);
  const dc = Number(group.dataset.dc);
  for ( const actor of actors ) {
    if ( isLocked(tries[actor.id]) ) {
      ui.notifications.warn(game.user.isGM ? L("Warn.Locked", { name: actor.name }) : L("Tooltip.Locked"));
      continue;
    }
    const rolls = group.dataset.skill
      ? await actor.rollSkill({ event, skill: group.dataset.skill, target: dc })
      : await actor.rollAbilityCheck({ event, ability: group.dataset.ability, target: dc });
    const roll = rolls?.[0];
    if ( !roll ) continue;
    const success = !!roll.isSuccess;
    let note = success ? "Notify.Pass" : "Notify.Fail";
    if ( success && !game.user.isGM ) note = answer ? "Notify.PassPage" : "Notify.PassSecret";
    ui.notifications.info(L(note, { name: actor.name }));

    const request = {
      action: "record",
      userId: game.user.id,
      actorUuid: actor.uuid,
      sourceUuid: source.uuid,
      answerUuid: answer?.uuid ?? null,
      secret: secret ?? null,
      skill: group.dataset.skill ?? null,
      ability: group.dataset.ability ?? null,
      success,
      total: roll.total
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
  const answer = data.answerUuid ? await fromUuid(data.answerUuid) : null;
  const secret = data.secret;
  if ( !user || !(actor instanceof Actor) || (source?.documentName !== "JournalEntryPage") ) return;
  if ( !answer && !secret ) return;
  if ( !actor.testUserPermission(user, "OWNER") ) return;
  if ( !source.testUserPermission(user, OBSERVER()) ) return;
  const check = findCheck(source, { secret, answerUuid: answer?.uuid, skill: data.skill, ability: data.ability });
  if ( !check ) return;
  const total = Number(data.total);
  if ( !Number.isFinite(total) ) return;
  const success = !!data.success && (total >= check.config.dc);

  const checkKey = checkKeyOf(check.config);
  const key = `attempts.${secret ?? answer.id}.${checkKey}.${actor.id}`;
  const previous = source.getFlag(MODULE, key);
  if ( isLocked(previous) ) return;
  if ( !previous?.success ) {
    await source.setFlag(MODULE, key, {
      name: actor.name, check: checkName(check.config), success, total, userId: user.id, time: Date.now()
    });
  }
  if ( !success ) return;

  const users = new Set(playerOwners(actor));
  if ( !user.isGM ) users.add(user);
  await grant({ source, answer, secret }, [...users]);

  if ( game.settings.get(MODULE, "offerShare") ) {
    const offer = {
      action: "offerShare", sourceUuid: source.uuid, answerUuid: answer?.uuid ?? null, secret, actorId: actor.id,
      check: checkKey,
      name: actor.name, label: check.label ?? L("Label", { check: checkName(check.config), dc: check.config.dc }),
      topic: answer?.name ?? source.name
    };
    game.socket.emit(SOCKET, offer);
    offerShare(offer);
  }
}

async function offerShare(data) {
  const recorded = await fromUuid(data.sourceUuid ?? "");
  const key = data.secret ?? (data.answerUuid ? foundry.utils.parseUuid(data.answerUuid)?.id : null);
  if ( !key || !recorded?.getFlag(MODULE, `attempts.${key}.${data.check}.${data.actorId}`)?.success ) return;
  const share = await foundry.applications.api.DialogV2.confirm({
    window: { title: L("ShareDialog.Title"), icon: "fa-solid fa-book-open-reader" },
    content: `<p>${L("ShareDialog.Body", {
      name: foundry.utils.escapeHTML(data.name),
      check: foundry.utils.escapeHTML(data.label),
      topic: foundry.utils.escapeHTML(data.topic)
    })}</p>`,
    yes: { label: L("ShareDialog.Yes"), icon: "fa-solid fa-users" },
    no: { label: L("ShareDialog.No") },
    rejectClose: false
  });
  if ( !share ) return;
  const source = await fromUuid(data.sourceUuid);
  const answer = data.answerUuid ? await fromUuid(data.answerUuid) : null;
  if ( !source || (!answer && !data.secret) ) return;
  await grant({ source, answer, secret: data.secret }, partyUsers());
  ui.notifications.info(L("Notify.Shared"));
}

function editedPage(menu) {
  const el = menu.view.dom.closest(".application, .app");
  const app = el ? (foundry.applications.instances.get(el.id) ?? ui.windows[el.dataset.appid]) : null;
  const doc = app?.document ?? app?.object;
  if ( doc?.documentName === "JournalEntryPage" ) return doc;
  if ( doc?.documentName === "JournalEntry" ) return doc.pages.get(app.pageId ?? app._pageId) ?? null;
  return null;
}

async function insertLoreCheck(menu) {
  const page = editedPage(menu);
  const esc = foundry.utils.escapeHTML;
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
      <input type="number" name="dc" value="15" min="1" step="1">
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
    <div class="form-group">
      <label>${L("Insert.Label")}</label>
      <input type="text" name="label" placeholder="${L("Insert.LabelHint")}">
    </div>
    <p class="hint bb-lore-secret-hint">${L("Insert.Hint")}</p>`;

  const data = await foundry.applications.api.DialogV2.prompt({
    window: { title: L("Insert.Title"), icon: "fa-solid fa-book-open-reader" },
    classes: ["bb-lore-insert"],
    position: { width: 440 },
    content,
    ok: {
      label: L("Insert.Ok"),
      icon: "fa-solid fa-check",
      callback: (event, button) => new foundry.applications.ux.FormDataExtended(button.form).object
    },
    render: (event, dialog) => {
      const form = dialog.element.querySelector("form");
      const fields = form.querySelector(".bb-lore-page-fields");
      const hint = form.querySelector(".bb-lore-secret-hint");
      const sync = () => {
        fields.hidden = form.elements.type.value !== "page";
        hint.hidden = !fields.hidden;
        dialog.setPosition({ height: "auto" });
      };
      form.elements.type.addEventListener("change", sync);
      sync();
    },
    rejectClose: false
  });
  if ( !data ) return;

  const [kind, checkKey] = String(data.check).split(":");
  const dc = Number(data.dc) || 15;
  const label = data.label?.trim() ? `{${data.label.trim().replace(/[{}]/g, "")}}` : "";
  const { state } = menu.view;
  const schema = state.schema;
  let tr = state.tr;
  const before = state.selection.$from.nodeBefore;
  const pad = (before?.isText && !/\s$/.test(before.text)) ? " " : "";

  if ( data.type === "page" ) {
    let ref = data.uuid?.trim().replace(/^@UUID\[|\](\{.*\})?$/g, "") || data.pageId;
    if ( !ref ) return ui.notifications.warn(L("Insert.NoPage"));
    const target = resolveAnswer(ref, page);
    if ( !target ) return ui.notifications.warn(L("Warn.Missing"));
    if ( target.parent === page?.parent ) ref = target.id;
    else ref = target.uuid;
    if ( data.hide && (target.ownership.default !== CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE) ) {
      await target.update({ "ownership.default": CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE });
    }
    tr = tr.replaceSelectionWith(schema.text(`${pad}@LoreCheck[${checkKey} dc=${dc} page=${ref}]${label}`), false);
    return menu.view.dispatch(tr.scrollIntoView());
  }

  const secretId = `secret-${foundry.utils.randomID()}`;
  tr = tr.replaceSelectionWith(schema.text(`${pad}@LoreCheck[${checkKey} dc=${dc} secret=${secretId}]${label}`), false);
  const tagText = answerTag({ [kind]: checkKey, dc });
  const block = schema.nodes.secret.create({
    id: secretId, classes: "bb-lore-answer", _preserve: { "data-lore-check": tagText }
  },
    schema.nodes.paragraph.create(null, schema.text(L("Insert.SecretText"))));
  const $pos = tr.selection.$to;
  let at = $pos.depth ? $pos.after(1) : $pos.pos;
  for ( let d = $pos.depth; d > 0; d-- ) {
    const parent = $pos.node(d - 1);
    const index = $pos.indexAfter(d - 1);
    if ( parent.canReplaceWith(index, index, schema.nodes.secret) ) { at = $pos.after(d); break; }
  }
  tr = tr.insert(at, block);
  menu.view.dispatch(tr.scrollIntoView());
}
