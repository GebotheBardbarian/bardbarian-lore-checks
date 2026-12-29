// Cards for Backstage Pass's phone version, which has no chat and no journals.
// All of this runs on the GM's computer, so what a player may see is always decided for `user`, never for game.user.

const MODULE = "bardbarian-lore-checks";
const pass = () => game.modules.get("bardbarians-backstage-pass")?.api;

function pageNow(uuid) {
  let page = null;
  try { page = uuid ? fromUuidSync(uuid, { strict: false }) : null; } catch { /* not a page we can reach */ }
  return page?.documentName === "JournalEntryPage" && page.getFlag ? page : null;
}

export function plainLinks(html, { checkName, parseConfig }) {
  const nameOf = args => {
    try { return checkName(parseConfig(args)) ?? ""; } catch { return ""; }
  };
  const nameAt = ref => {
    try { return fromUuidSync(ref.split("#")[0], { strict: false })?.name ?? ""; } catch { return ""; }
  };
  return String(html ?? "")
    .replace(/@LoreCheck\[([^\]]+)](?:{([^}]+)})?/gi, (all, args, label) => label ?? nameOf(args))
    .replace(/\[\[\/(\w+)\s*([^\]]*)]]+(?:{([^}]+)})?/g, (all, command, args, label) => {
      if ( label ) return label;
      const words = args.replace(/\bdc\s*=?\s*\S+/gi, "").trim();
      if ( /^(check|skill|tool|concentration|save)$/i.test(command) ) {
        return [nameOf(words), /save|concentration/i.test(command) ? "save" : "check"].filter(Boolean).join(" ");
      }
      return words.replace(/#.*$/, "").trim();
    })
    .replace(/\[\[([^\]]*)]]/g, "$1")
    .replace(/&Reference\[([^\]]+)](?:{([^}]+)})?/gi, (all, ref, label) =>
      label ?? ref.split(/\s+/)[0].replace(/^\w+=/, "").replace(/-/g, " "))
    .replace(/@(\w+)\[([^\]]+)](?:{([^}]+)})?/g, (all, type, ref, label) => label ?? (type === "UUID" ? nameAt(ref) : ""));
}

export function phoneCards(tools) {
  const { L, observer, knowsSecret, checkTries, isLocked, advantageSource, checkName, record, playerHTML, setting,
    passiveOf, mayRollForMore, needsCharacter } = tools;

  const mayRead = (lorePage, user) => !!lorePage?.testUserPermission(user, observer());
  const known = ({ source, lorePage, secrets }, user) => secrets.length
    ? !!source && knowsSecret(source, secrets, user) : mayRead(lorePage, user);

  const loreOf = data => ({
    source: pageNow(data.sourceUuid), lorePage: pageNow(data.pageUuid), secrets: data.secrets ?? []
  });

  const mayTryMore = ({ source, secrets }, check, user, actor) => !!source && mayRollForMore(source, secrets, check, actor, user);

  function standing(message, request, user, actor) {
    const lore = loreOf(request);
    const key = lore.secrets[0] ?? lore.lorePage?.id;
    const entry = lore.source && key ? checkTries(lore.source, key, request.skill ?? request.ability)[actor.id] : null;
    const fresh = !!entry && (entry.time >= message.timestamp);
    if ( mayTryMore(lore, request, user, actor) ) return fresh ? "again" : "more";
    if ( known(lore, user) ) return fresh && (entry.success || passiveOf(lore.source, key, actor.id)) ? "done" : "known";
    if ( isLocked(entry) ) return fresh ? "done" : "locked";
    return entry ? "again" : "roll";
  }

  function read({ message, user, actor }) {
    const recalled = message.getFlag(MODULE, "recalled");
    if ( recalled ) {
      if ( !message.author?.isGM ) return null;
      const { lorePage } = loreOf(recalled);
      return {
        title: L(recalled.shared ? "Phone.Shared" : "Phone.Recalled"),
        lines: [mayRead(lorePage, user) ? lorePage.name : ""], buttons: []
      };
    }

    const request = message.getFlag(MODULE, "request");
    if ( !request || !message.author?.isGM || !actor?.testUserPermission(user, "OWNER") ) return null;
    const state = standing(message, request, user, actor);
    if ( state === "done" ) return null;
    const card = { title: request.label || checkName(request), lines: [request.prompt ?? ""], buttons: [] };
    if ( state === "known" ) card.lines.push(L("Notify.Known"));
    else if ( state === "locked" ) card.lines.push(L("Tooltip.Locked"));
    else if ( needsCharacter(user, actor) ) card.lines.push(needsCharacter(user, actor));
    else {
      const from = advantageSource(actor, request.adv);
      if ( from ) card.lines.push(L("Phone.Advantage", { source: from.name }));
      if ( state === "more" ) card.lines.push(L("Phone.More"));
      card.optional = state !== "roll";
      card.buttons.push({ id: "roll", label: L("PostDialog.Roll", { check: checkName(request) }) });
    }
    return card;
  }

  async function open({ message, user, actor }) {
    const recalled = message.getFlag(MODULE, "recalled");
    const request = recalled ? null : message.getFlag(MODULE, "request");
    if ( !recalled && (!request || !actor || (standing(message, request, user, actor) !== "known")) ) return [];
    const data = recalled ?? request;
    const secrets = data.secrets ?? [];
    const page = await fromUuid((secrets.length ? data.sourceUuid : data.pageUuid) ?? "");
    if ( page?.documentName !== "JournalEntryPage" ) return [L("Warn.Missing")];
    const { noKey, html } = await playerHTML(page, user, secrets);
    if ( noKey ) return [L("Lock.AskGM")];
    const lines = pass()?.phoneText?.(plainLinks(html, tools)) ?? [];
    return lines.length ? lines : [L("Phone.NoText")];
  }

  async function answer({ message, user, actor, button, roll }) {
    const request = message.getFlag(MODULE, "request");
    if ( (button !== "roll") || !request || !actor ) return;
    const source = await fromUuid(request.sourceUuid ?? "");
    const lorePage = request.pageUuid ? await fromUuid(request.pageUuid) : null;
    const secrets = request.secrets ?? [];
    if ( !source || (!lorePage && !secrets.length) ) return { error: L("Warn.Missing") };

    const unmade = needsCharacter(user, actor);
    if ( unmade ) return { error: unmade };
    const more = mayTryMore({ source, secrets }, request, user, actor);
    const { skill, ability, dc, hideDC, adv } = request;
    const options = skill ? { skill } : { ability };
    if ( !hideDC ) options.target = dc;
    if ( advantageSource(actor, adv) ) options.advantage = true;
    const hidden = setting("privateRolls") ? { rollMode: tools.blindMode() } : {};
    const [result] = await roll(L("Phone.Check", { check: checkName(request) }), (config, dialog, chat) =>
      actor[skill ? "rollSkill" : "rollAbilityCheck"]({ ...config, ...options }, dialog, { ...chat, ...hidden }));
    if ( !result ) return;

    const saved = await record({
      actorUuid: actor.uuid, sourceUuid: source.uuid, pageUuid: lorePage?.uuid ?? null, secret: secrets[0] ?? null,
      skill, ability, total: result.total, messageId: message.id, userId: user.id
    });
    if ( saved?.noKey ) return { error: L("Lock.AskGM") };
    if ( !saved?.recorded ) return { error: L("Phone.NotSaved") };
    if ( more && (!saved.success || saved.nothingNew) ) return { success: false, text: L("Notify.YouFailMore") };
    return { success: saved.success, text: L(saved.success ? "Phone.YouPass" : "Notify.YouFail") };
  }

  return { id: MODULE, read, open, answer };
}

export function registerPhoneCards(tools) {
  pass()?.addPhoneCards?.(phoneCards(tools));
}

export const onPhone = users => users.filter(u => pass()?.isOnPhone?.(u));
