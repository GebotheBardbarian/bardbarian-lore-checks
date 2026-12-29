// Text locking: hidden lore is stored encrypted, and only a GM browser that holds the key can read it.
// Players' browsers get ciphertext until a GM's browser sends them the parts they've earned.

const MODULE = "bardbarian-lore-checks";
const MARK = "(Locked by Lore Checks)";
const MARK_HTML = `<p>${MARK}</p>`;
const alreadySealed = () => ({ bbLoreSealed: true });
const TIMEOUT = 8000;

const L = (key, data) => data ? game.i18n.format(`BBLORE.Lock.${key}`, data) : game.i18n.localize(`BBLORE.Lock.${key}`);
const { getProperty, setProperty, hasProperty, deepClone, mergeObject, randomID } = foundry.utils;

/* -------------------------------------------- */
/*  Key                                         */
/* -------------------------------------------- */

let key = null;
let keyId = null;
let keyReady = null;
const plain = new Map();
const failed = new Set();

const toB64 = bytes => {
  let text = "";
  for ( let i = 0; i < bytes.length; i += 0x8000 ) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const fromB64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const storageKey = () => `${MODULE}.key.${game.world.id}`;
const worldKeyId = () => game.settings.get(MODULE, "lockKeyId") || null;

async function readKey(raw) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
  const id = Array.from(hash.slice(0, 6), b => b.toString(16).padStart(2, "0")).join("");
  return { id, key: await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]) };
}

async function loadKey() {
  key = keyId = null;
  if ( !game.user.isGM || !globalThis.crypto?.subtle ) return;
  const stored = localStorage.getItem(storageKey());
  if ( !stored ) return;
  try {
    ({ key, id: keyId } = await readKey(fromB64(stored)));
  } catch(err) {
    console.error(`${MODULE} | The saved key can't be read:`, err);
  }
}

const ready = () => keyReady ??= loadKey();

export function hasKey() {
  return !!key && (!worldKeyId() || (worldKeyId() === keyId));
}

export async function seal(text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  const token = `v1.${keyId}.${toB64(iv)}.${toB64(new Uint8Array(data))}`;
  if ( await open(token) !== text ) throw new Error("Locked text did not read back correctly.");
  plain.set(token, text);
  return token;
}

async function open(token) {
  const [version, id, iv, data] = token.split(".");
  if ( (version !== "v1") || (id !== keyId) ) throw new Error("This text was locked with a different key.");
  return new TextDecoder().decode(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, key, fromB64(data)));
}

/* -------------------------------------------- */
/*  Reading locks                               */
/* -------------------------------------------- */

const lockOf = doc => doc?._source?.flags?.[MODULE]?.lock ?? null;
export const isJournalLocked = entry => !!entry?._source?.flags?.[MODULE]?.locked;

export const isPageLocked = page => (page?.documentName === "JournalEntryPage") && !!lockOf(page);

function tokensOf(doc) {
  const lock = lockOf(doc);
  if ( !lock ) return [];
  return [lock.text, ...Object.values(lock.secrets ?? {}), ...Object.values(lock.flags ?? {}).map(f => f.token)].filter(Boolean);
}

export function isUnreadable(page) {
  const lock = lockOf(page);
  return (lock?.mode === "page") && !plain.has(lock.text);
}

async function decrypt(doc) {
  await ready();
  if ( !key ) return false;
  let ok = true;
  for ( const token of tokensOf(doc) ) {
    if ( plain.has(token) ) continue;
    try {
      plain.set(token, await open(token));
    } catch(err) {
      ok = false;
      if ( !failed.has(token) ) console.warn(`${MODULE} | Could not unlock text in ${doc.uuid}:`, err.message);
      failed.add(token);
    }
  }
  return ok;
}

const queued = new Set();
function decryptLater(doc) {
  if ( queued.has(doc) ) return;
  queued.add(doc);
  decrypt(doc).then(() => {
    queued.delete(doc);
    if ( !tokensOf(doc).some(t => plain.has(t)) ) return;
    doc.reset();
    doc.render(false);
    doc.parent?.render?.(false);
  });
}

const topSecrets = (root, test=() => true) => {
  const found = [];
  for ( const s of root.querySelectorAll("section.secret:not(.revealed)") ) {
    if ( !found.some(f => f.contains(s)) && test(s) ) found.push(s);
  }
  return found;
};

function parse(html) {
  const template = document.createElement("template");
  template.innerHTML = String(html ?? "");
  return template;
}

const isMark = html => parse(html).content.textContent.trim() === MARK;

function fillSecrets(content, secrets) {
  if ( !String(content ?? "").includes(MARK) ) return content;
  const template = parse(content);
  for ( const section of template.content.querySelectorAll("section.secret[id]") ) {
    const text = secrets(section.id);
    if ( (text !== undefined) && (section.textContent.trim() === MARK) ) section.innerHTML = text;
  }
  return template.innerHTML;
}

const readSecrets = lock => id => plain.get(lock?.secrets?.[id]);

function readableText(page) {
  const lock = lockOf(page);
  const { content, markdown } = page._source.text ?? {};
  if ( lock?.mode === "page" ) return plain.has(lock.text) ? JSON.parse(plain.get(lock.text)) : { content, markdown };
  return { content: lock ? fillSecrets(content, readSecrets(lock)) : content, markdown };
}

function showPlain(doc) {
  const lock = lockOf(doc);
  if ( !lock || !game.user?.isGM ) return;
  if ( tokensOf(doc).some(t => !plain.has(t) && !failed.has(t)) ) decryptLater(doc);
  if ( doc.documentName === "JournalEntry" ) {
    for ( const { path, token } of Object.values(lock.flags ?? {}) ) {
      if ( plain.has(token) ) setProperty(doc.flags, path, JSON.parse(plain.get(token)));
    }
    return;
  }
  Object.assign(doc.text, readableText(doc));
}

/* -------------------------------------------- */
/*  Writing locks                               */
/* -------------------------------------------- */

const operators = () => foundry.data.operators;
const replaceWith = value => operators().ForcedReplacement.create(value);
const remove = () => new (operators().ForcedDeletion)();

function playersCanSee(page) {
  const { INHERIT, OBSERVER } = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  let level = page.ownership.default;
  if ( level === INHERIT ) level = page.parent?.ownership.default ?? 0;
  return level >= OBSERVER;
}

function lockMode(page, content) {
  if ( page.type !== "text" ) return null;
  if ( !playersCanSee(page) ) return content || page._source.text.markdown ? "page" : null;
  return topSecrets(parse(content).content).length ? "secrets" : null;
}

async function sealText(mode, { content="", markdown="" }, old) {
  content ??= "";
  markdown ??= "";
  if ( mode === "page" ) {
    const text = JSON.stringify({ content, markdown });
    const token = (plain.get(old?.text) === text) ? old.text : await seal(text);
    return { text: { content: MARK_HTML, markdown: "" }, lock: { mode, text: token } };
  }
  const template = parse(content);
  const secrets = {};
  for ( const section of topSecrets(template.content) ) {
    section.id ||= `secret-${randomID()}`;
    const token = old?.secrets?.[section.id];
    if ( section.textContent.trim() === MARK ) {
      if ( token ) secrets[section.id] = token;
      continue;
    }
    secrets[section.id] = (plain.get(token) === section.innerHTML) ? token : await seal(section.innerHTML);
    section.innerHTML = MARK_HTML;
  }
  return { text: { content: template.innerHTML, markdown: "" }, lock: { mode, secrets } };
}

function refuse(message) {
  ui.notifications.error(L(message), { permanent: false });
  return false;
}

async function sealPageChanges(page, changes) {
  const old = lockOf(page);
  const text = changes.text;
  if ( !text || !(("content" in text) || ("markdown" in text)) ) return;
  if ( !old && !isJournalLocked(page.parent) ) return;
  await decrypt(page);
  const readable = tokensOf(page).every(t => plain.has(t));

  const current = readableText(page);
  let content = ("content" in text) ? (text.content ?? "") : current.content;
  const markdown = ("markdown" in text) ? text.markdown : (old?.mode === "page" ? current.markdown : "");
  if ( old?.mode === "page" ) {
    if ( !readable || !hasKey() ) return refuse("NeedKeyToEdit");
    if ( isMark(content) ) content = current.content;
  }
  else if ( old ) {
    content = fillSecrets(content, readSecrets(old));
    const revealedMark = Array.from(parse(content).content.querySelectorAll("section.secret.revealed"))
      .some(s => s.textContent.trim() === MARK);
    if ( revealedMark ) return refuse("NeedKeyToEdit");
  }

  const mode = old?.mode ?? lockMode(page, content);
  if ( !mode ) return;
  if ( !hasKey() ) {
    const fresh = topSecrets(parse(content).content, s => s.textContent.trim() !== MARK);
    if ( (mode === "page") || fresh.length ) return refuse("NeedKeyToEdit");
  }
  const sealed = await sealText(mode, { content, markdown }, old);
  Object.assign(text, sealed.text);
  setProperty(changes, `flags.${MODULE}.lock`, replaceWith(sealed.lock));
}

const flagPaths = entry => {
  const hidden = (entry.ownership.default ?? 0) < CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER;
  const paths = {};
  for ( const [name, { path, hiddenOnly }={}] of Object.entries(game.settings.get(MODULE, "lockFlags") ?? {}) ) {
    if ( path && (hidden || !hiddenOnly) ) paths[name] = path;
  }
  return paths;
};
const isEmpty = value => !value || ((typeof value === "object") && foundry.utils.isEmpty(value));

async function sealEntryChanges(entry, changes) {
  for ( const change of (Array.isArray(changes.pages) ? changes.pages : []) ) {
    const page = entry.pages.get(change._id);
    if ( page && (await sealPageChanges(page, change) === false) ) return false;
  }
  if ( !isJournalLocked(entry) || !changes.flags ) return;
  const old = lockOf(entry)?.flags ?? {};
  const paths = { ...flagPaths(entry) };
  for ( const [name, { path }] of Object.entries(old) ) paths[name] = path;
  const touched = Object.entries(paths).filter(([, path]) => hasProperty(changes.flags, path));
  if ( !touched.length ) return;
  await decrypt(entry);
  const next = { ...old };
  for ( const [name, path] of touched ) {
    let value = getProperty(changes.flags, path);
    if ( value instanceof foundry.data.operators.DataFieldOperator ) {
      if ( value instanceof foundry.data.operators.ForcedDeletion ) delete next[name];
      continue;
    }
    const current = getProperty(entry.flags, path);
    if ( !hasKey() || (old[name] && !plain.has(old[name].token)) ) {
      if ( isEmpty(value) ) { setProperty(changes.flags, path, remove()); continue; }
      return refuse("NeedKeyToEdit");
    }
    if ( foundry.utils.getType(value) === "Object" ) {
      value = mergeObject(deepClone(current ?? {}), value, { inplace: false, applyOperators: true });
    }
    if ( isEmpty(value) ) delete next[name];
    else {
      const text = JSON.stringify(value);
      next[name] = { path, token: plain.get(old[name]?.token) === text ? old[name].token : await seal(text) };
    }
    setProperty(changes.flags, path, remove());
  }
  setProperty(changes.flags, `${MODULE}.lock`, replaceWith({ flags: next }));
}

async function sealNewPage(page) {
  const old = lockOf(page);
  const { content, markdown } = page._source.text ?? {};
  if ( (page.type !== "text") || (!old && !isJournalLocked(page.parent)) ) return;
  if ( old?.mode === "page" ? isMark(content) : (old && !topSecrets(parse(content).content, s => s.textContent.trim() !== MARK).length) ) return;
  const mode = old?.mode ?? lockMode(page, content);
  if ( !mode ) return;
  await ready();
  if ( !hasKey() ) return refuse("NeedKeyToEdit");
  const sealed = await sealText(mode, { content, markdown }, old);
  page.updateSource({ text: sealed.text, flags: { [MODULE]: { lock: replaceWith(sealed.lock) } } });
}

/* -------------------------------------------- */
/*  Locking and unlocking journals              */
/* -------------------------------------------- */

function progressBar(label, total) {
  if ( total < 5 ) return { step() {}, done() {} };
  const bar = ui.notifications.info(L(label), { progress: true });
  let n = 0;
  return { step: () => bar.update({ pct: ++n / total }), done: () => bar.update({ pct: 1 }) };
}

export async function lockEntries(entries) {
  if ( !await ensureKey() ) return null;
  const count = { pages: 0, failed: 0 };
  const progress = progressBar("Locking", entries.length);
  for ( const entry of entries ) {
    progress.step();
    try {
      const updates = [];
      for ( const page of entry.pages ) {
        const old = lockOf(page);
        if ( old && !await decrypt(page) ) { count.failed++; continue; }
        const { content, markdown } = readableText(page);
        const mode = lockMode(page, content);
        if ( !mode || (old && ((old.mode === "page") || (old.mode === mode))) ) continue;
        const sealed = await sealText(mode, { content, markdown }, null);
        updates.push({ _id: page.id, text: sealed.text, flags: { [MODULE]: { lock: replaceWith(sealed.lock) } } });
      }
      const flags = { ...(lockOf(entry)?.flags ?? {}) };
      const changes = {};
      for ( const [name, path] of Object.entries(flagPaths(entry)) ) {
        const value = getProperty(entry._source.flags, path);
        if ( isEmpty(value) ) continue;
        flags[name] = { path, token: await seal(JSON.stringify(value)) };
        setProperty(changes, path, remove());
      }
      if ( !foundry.utils.isEmpty(changes) ) setProperty(changes, `${MODULE}.lock`, replaceWith({ flags }));
      if ( !isJournalLocked(entry) ) setProperty(changes, `${MODULE}.locked`, true);
      // Mark the journal before its pages, so anything saved from here on is locked too.
      if ( !foundry.utils.isEmpty(changes) ) await entry.update({ flags: changes }, alreadySealed());
      if ( updates.length ) await entry.updateEmbeddedDocuments("JournalEntryPage", updates, alreadySealed());
      count.pages += updates.length;
    } catch(err) {
      count.failed++;
      console.error(`${MODULE} | Could not lock ${entry.name}:`, err);
    }
  }
  progress.done();
  return count;
}

export async function unlockEntries(entries) {
  const count = { pages: 0, failed: 0 };
  const progress = progressBar("Unlocking", entries.length);
  for ( const entry of entries ) {
    progress.step();
    let clean = true;
    const updates = [];
    for ( const page of entry.pages ) {
      const lock = lockOf(page);
      if ( !lock ) continue;
      if ( !await decrypt(page) ) { clean = false; count.failed++; continue; }
      const text = lock.mode === "page" ? JSON.parse(plain.get(lock.text))
        : { content: fillSecrets(page._source.text.content, readSecrets(lock)) };
      updates.push({ _id: page.id, text, flags: { [MODULE]: { lock: remove() } } });
    }
    const flags = {};
    const lock = lockOf(entry);
    if ( lock && !await decrypt(entry) ) { clean = false; count.failed++; }
    else for ( const { path, token } of Object.values(lock?.flags ?? {}) ) {
      setProperty(flags, path, replaceWith(JSON.parse(plain.get(token))));
    }
    try {
      if ( updates.length ) await entry.updateEmbeddedDocuments("JournalEntryPage", updates, alreadySealed());
      count.pages += updates.length;
      if ( clean && (lock || isJournalLocked(entry)) ) {
        flags[MODULE] = { locked: remove(), ...(lock ? { lock: remove() } : {}) };
        await entry.update({ flags }, alreadySealed());
      }
    } catch(err) {
      count.failed++;
      console.error(`${MODULE} | Could not unlock ${entry.name}:`, err);
    }
  }
  progress.done();
  return count;
}

const hasLocks = entry => isJournalLocked(entry) || !!lockOf(entry) || entry.pages.some(p => lockOf(p));
const lockedEntries = () => game.journal.filter(hasLocks);

export function openEntries() {
  return game.journal.filter(entry =>
    Object.values(flagPaths(entry)).some(path => !isEmpty(getProperty(entry._source.flags, path)))
    || entry.pages.some(page => {
      const old = lockOf(page);
      const mode = lockMode(page, page._source.text?.content);
      return mode && (!old || ((mode === "page") && (old.mode !== "page")));
    }));
}

/* -------------------------------------------- */
/*  Sending unlocked text to players            */
/* -------------------------------------------- */

const revealedTo = (page, user) => {
  const revealed = page.getFlag(MODULE, "revealed") ?? {};
  return new Set(Object.keys(revealed).filter(id => (revealed[id] ?? []).includes(user.id)));
};

const shown = new Map();
function rememberShown(doc, { force=false, users }={}) {
  if ( !force || !doc?.uuid ) return;
  const ids = users?.length ? Array.from(users, u => u.id ?? u) : game.users.map(u => u.id);
  const set = shown.get(doc.uuid) ?? new Set();
  for ( const id of ids ) set.add(id);
  shown.set(doc.uuid, set);
}
const wasShown = (page, user) => [page, page.parent].some(d => shown.get(d?.uuid)?.has(user.id));

export async function handleRead({ pageUuid }, user) {
  const page = await fromUuid(pageUuid ?? "");
  const lock = lockOf(page);
  if ( !user || user.isGM || (page?.documentName !== "JournalEntryPage") || !lock ) return {};
  await decrypt(page);
  if ( !tokensOf(page).every(t => plain.has(t)) ) return { noKey: true };

  const known = revealedTo(page, user);
  const template = parse(readableText(page).content);
  const secrets = {};
  for ( const id of known ) {
    const section = template.content.querySelector(`section.secret#${CSS.escape(id)}`);
    if ( !section ) continue;
    const copy = section.cloneNode(true);
    for ( const s of copy.querySelectorAll("section.secret:not(.revealed)") ) if ( !known.has(s.id) ) s.remove();
    secrets[id] = copy.innerHTML;
  }
  if ( lock.mode !== "page" ) return { secrets };
  if ( !page.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER) && !wasShown(page, user) ) return { secrets };
  for ( const s of template.content.querySelectorAll("section.secret:not(.revealed)") ) if ( !known.has(s.id) ) s.remove();
  return { secrets, content: template.innerHTML };
}

export async function playerHTML(page, user, ids=[]) {
  await decrypt(page);
  if ( !tokensOf(page).every(t => plain.has(t)) ) return { noKey: true };
  const known = revealedTo(page, user);
  const root = parse(readableText(page).content ?? "").content;
  for ( const s of root.querySelectorAll("section.secret:not(.revealed)") ) if ( !known.has(s.id) ) s.remove();
  if ( ids.length ) {
    return { html: ids.filter(id => known.has(id))
      .map(id => root.querySelector(`section.secret#${CSS.escape(id)}`)?.innerHTML ?? "").join("") };
  }
  if ( !page.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER) ) return { html: "" };
  const div = document.createElement("div");
  div.append(root);
  return { html: div.innerHTML };
}

export async function askGMs(name, data) {
  const active = game.users.activeGM;
  const gms = [active, ...game.users.filter(u => u.isGM && u.active && !u.isSelf && (u !== active))].filter(Boolean);
  let answer = null;
  for ( const gm of gms ) {
    try {
      answer = await gm.query(`${MODULE}.${name}`, data, { timeout: TIMEOUT });
      if ( !answer?.noKey ) return answer;
    } catch(err) {
      console.error(`${MODULE} | ${name} failed:`, err);
    }
  }
  return answer;
}

const received = new Map();
async function readAsPlayer(page) {
  const mayOpen = page.testUserPermission(game.user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER);
  const signature = JSON.stringify([tokensOf(page), [...revealedTo(page, game.user)].sort(), mayOpen]);
  const saved = received.get(page.uuid);
  if ( saved?.signature === signature ) return saved.answer;
  if ( (lockOf(page).mode === "secrets") && !revealedTo(page, game.user).size ) return { secrets: {} };
  const answer = await askGMs("read", { pageUuid: page.uuid });
  if ( answer?.secrets ) received.set(page.uuid, { signature, answer });
  return answer ?? {};
}

const notice = key => `<p class="bb-lore-locked"><i class="fa-solid fa-lock" inert></i> ${L(key)}</p>`;

export async function restoreText(content, page) {
  const lock = lockOf(page);
  if ( !lock || (page.documentName !== "JournalEntryPage") || !String(content ?? "").includes(MARK) ) return content;
  if ( game.user.isGM ) {
    await decrypt(page);
    if ( lock.mode === "page" ) {
      return plain.has(lock.text) ? JSON.parse(plain.get(lock.text)).content : notice("NoKeyHere");
    }
    return fillSecrets(content, id => plain.get(lock.secrets?.[id]) ?? (lock.secrets?.[id] ? notice("NoKeyHere") : undefined));
  }
  const answer = await readAsPlayer(page);
  if ( lock.mode === "page" ) return answer.content ?? notice("AskGM");
  const known = revealedTo(page, game.user);
  return fillSecrets(content, id => known.has(id) ? (answer.secrets?.[id] ?? notice("AskGM")) : undefined);
}

export async function secretsHTML(page, ids) {
  let html;
  if ( game.user.isGM ) {
    await decrypt(page);
    const root = parse(readableText(page).content).content;
    html = ids.map(id => root.querySelector(`section.secret#${CSS.escape(id)}`)?.innerHTML ?? "").join("");
    if ( html.includes(MARK) ) return notice("NoKeyHere");
  } else {
    const answer = await readAsPlayer(page);
    html = ids.map(id => answer.secrets?.[id] ?? "").join("");
  }
  return html || notice("AskGM");
}

/* -------------------------------------------- */
/*  Key dialogs                                 */
/* -------------------------------------------- */

const { DialogV2 } = foundry.applications.api;

function saveKeyFile() {
  const stored = localStorage.getItem(storageKey());
  if ( !stored ) return;
  foundry.utils.saveDataToFile(JSON.stringify({
    about: "Recovery key for text locked by Bardbarian's Lore Checks. Keep it private, and outside Foundry's Data folder.",
    world: game.world.id, keyId, key: stored
  }, null, 2), "application/json", `lore-checks-key-${game.world.id}.json`);
}

async function createKey() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem(storageKey(), toB64(raw));
  await (keyReady = loadKey());
  saveKeyFile();
  const saved = await DialogV2.wait({
    classes: ["bardbarian"],
    window: { title: L("KeyMade.Title"), icon: "fa-solid fa-key" },
    position: { width: 460 },
    content: `<p>${L("KeyMade.Body")}</p>`,
    buttons: [
      { action: "yes", label: L("KeyMade.Yes"), icon: "fa-solid fa-check" },
      { action: "no", label: L("KeyMade.No"), icon: "fa-solid fa-xmark", default: true }
    ],
    rejectClose: false
  });
  const taken = !!worldKeyId();
  if ( (saved !== "yes") || taken ) {
    localStorage.removeItem(storageKey());
    await (keyReady = loadKey());
    return taken ? refuse("KeyTaken") : false;
  }
  await game.settings.set(MODULE, "lockKeyId", keyId);
  return true;
}

async function addKey() {
  const data = await DialogV2.prompt({
    classes: ["bardbarian"],
    window: { title: L("AddKey.Title"), icon: "fa-solid fa-key" },
    position: { width: 460 },
    content: `<p>${L("AddKey.Body")}</p><input type="file" name="file" accept=".json,application/json">`,
    ok: { label: L("AddKey.Ok"), icon: "fa-solid fa-check",
      callback: (event, button) => button.form.elements.file.files[0]?.text() },
    rejectClose: false
  });
  const text = await data;
  if ( !text ) return false;
  try {
    const { key: value } = JSON.parse(text);
    const raw = fromB64(value);
    const { id } = await readKey(raw);
    if ( worldKeyId() && (id !== worldKeyId()) ) return refuse("WrongKey");
    localStorage.setItem(storageKey(), toB64(raw));
    await (keyReady = loadKey());
    if ( !worldKeyId() ) await game.settings.set(MODULE, "lockKeyId", id);
  } catch(err) {
    console.error(`${MODULE} | Could not read the key file:`, err);
    return refuse("WrongKey");
  }
  refreshAll();
  ui.notifications.info(L("KeyAdded"));
  return true;
}

async function ensureKey() {
  if ( !globalThis.crypto?.subtle ) return refuse("NotSecure");
  await ready();
  if ( hasKey() ) {
    if ( !worldKeyId() ) await game.settings.set(MODULE, "lockKeyId", keyId);
    return true;
  }
  return worldKeyId() ? addKey() : createKey();
}

function refreshAll() {
  failed.clear();
  for ( const entry of game.journal ) {
    for ( const doc of [entry, ...entry.pages] ) if ( tokensOf(doc).length ) decryptLater(doc);
  }
}

class TextLocks extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "bb-lore-locks",
    classes: ["bardbarian", "bb-lore-locks"],
    window: { title: "BBLORE.Lock.Title", icon: "fa-solid fa-lock" },
    position: { width: 460 },
    actions: {
      save: () => saveKeyFile(),
      add: async function() { await addKey(); this.render(); },
      lock: async function() { await confirmLock(openEntries(), "ConfirmLockAll"); this.render(); },
      unlock: async function() { await confirmUnlock(lockedEntries()); this.render(); },
      reset: async function() { await startOver(); this.render(); }
    }
  };

  async _renderHTML() {
    await ready();
    const locked = lockedEntries().length;
    const open = globalThis.crypto?.subtle ? openEntries().length : 0;
    const button = (action, icon, label) =>
      `<button type="button" data-action="${action}"><i class="fa-solid ${icon}" inert></i> ${L(label)}</button>`;
    const state = !globalThis.crypto?.subtle ? "NotSecure" : hasKey() ? "Status.Ready" : worldKeyId() ? "Status.NoKey" : "Status.None";
    return `<p>${L(state)}</p><p>${L("Status.Count", { count: locked })}<br>${L("Status.Open", { count: open })}</p><p class="hint">${L("Status.How")}</p>
      ${open && (hasKey() || !worldKeyId()) ? button("lock", "fa-lock", "LockAll") : ""}
      ${hasKey() ? button("save", "fa-download", "SaveKey") : ""}
      ${!hasKey() ? button("add", "fa-key", "AddKey.Title") : ""}
      ${locked && hasKey() ? button("unlock", "fa-lock-open", "UnlockAll") : ""}
      ${!locked && worldKeyId() ? button("reset", "fa-rotate-left", "Reset.Title") : ""}`;
  }

  _replaceHTML(result, content) { content.innerHTML = result; }
}

async function startOver() {
  if ( lockedEntries().length ) return;
  const yes = await DialogV2.confirm({
    classes: ["bardbarian"],
    window: { title: L("Reset.Title"), icon: "fa-solid fa-rotate-left" },
    content: `<p>${L("Reset.Body")}</p>`, rejectClose: false
  });
  if ( !yes ) return;
  localStorage.removeItem(storageKey());
  await game.settings.set(MODULE, "lockKeyId", "");
  await (keyReady = loadKey());
}

function report(count, message) {
  if ( !count ) return;
  if ( count.failed ) ui.notifications.error(L("SomeFailed", { count: count.failed }), { permanent: true });
  ui.notifications.info(L(message, { count: count.pages }));
}

async function confirmLock(entries, message="ConfirmLock") {
  const yes = await DialogV2.confirm({
    classes: ["bardbarian"],
    window: { title: L("LockText"), icon: "fa-solid fa-lock" },
    position: { width: 460 },
    content: `<p>${L(message, { count: entries.length })}</p>`, rejectClose: false
  });
  if ( yes ) report(await lockEntries(entries), "Locked");
}

async function confirmUnlock(entries) {
  const yes = await DialogV2.confirm({
    classes: ["bardbarian"],
    window: { title: L("UnlockText"), icon: "fa-solid fa-lock-open" },
    position: { width: 460 },
    content: `<p>${L("ConfirmUnlock", { count: entries.length })}</p>`, rejectClose: false
  });
  if ( !yes ) return;
  if ( entries.some(e => tokensOf(e).length || e.pages.some(p => tokensOf(p).length)) && !await ensureKey() ) return;
  report(await unlockEntries(entries), "Unlocked");
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

function wrap(proto, name, fn) {
  const original = proto[name];
  proto[name] = function(...args) { return fn.call(this, original.bind(this), ...args); };
}

Hooks.once("init", () => {
  game.settings.register(MODULE, "lockKeyId", { scope: "world", config: false, type: String, default: "" });
  game.settings.register(MODULE, "lockFlags", { scope: "world", config: false, type: Object, default: {} });
  game.settings.registerMenu(MODULE, "locks", {
    name: "BBLORE.Lock.Title", label: "BBLORE.Lock.Open", hint: "BBLORE.Lock.Hint",
    icon: "fa-solid fa-lock", type: TextLocks, restricted: true
  });
  CONFIG.queries[`${MODULE}.read`] = (data, { user }) => handleRead(data, user);

  const { JournalEntry, JournalEntryPage } = foundry.documents;
  for ( const cls of [JournalEntry, JournalEntryPage] ) {
    wrap(cls.prototype, "prepareDerivedData", function(original) {
      original();
      showPlain(this);
    });
  }
  const guard = sealer => async function(original, changes, options, user) {
    if ( await original(changes, options, user) === false ) return false;
    if ( !options.bbLoreSealed && (await sealer(this, changes) === false) ) return false;
  };
  wrap(JournalEntryPage.prototype, "_preUpdate", guard(sealPageChanges));
  wrap(JournalEntry.prototype, "_preUpdate", guard(sealEntryChanges));
  wrap(JournalEntryPage.prototype, "_preCreate", guard(page => sealNewPage(page)));

  // Shared editing sends text to the server as it's typed, so locked pages are edited by one person at a time.
  const { JournalEntryPageProseMirrorSheet } = foundry.applications.sheets.journal;
  wrap(JournalEntryPageProseMirrorSheet.prototype, "_renderHTML", async function(original, ...args) {
    const parts = await original(...args);
    if ( !this.isView && (isPageLocked(this.document) || isJournalLocked(this.document?.parent)) ) {
      for ( const part of Object.values(parts) ) {
        const editors = [part, ...part.querySelectorAll("prose-mirror")].filter(e => e.matches?.("prose-mirror"));
        for ( const editor of editors ) editor.removeAttribute("collaborate");
      }
    }
    return parts;
  });

  const { Journal } = foundry.documents.collections;
  const show = Journal.show;
  Journal.show = function(doc, options) {
    rememberShown(doc, options);
    return show.call(this, doc, options);
  };
});

Hooks.once("ready", async () => {
  if ( !game.user.isGM ) return;
  await ready();
  refreshAll();
  if ( worldKeyId() && !hasKey() && lockedEntries().length ) ui.notifications.warn(L("Status.NoKey"));
});

const refreshDirectory = foundry.utils.debounce(() => ui.journal?.render(), 250);
const entryFor = li => game.journal.get(li.closest("[data-entry-id]")?.dataset.entryId);
Hooks.on("getJournalEntryContextOptions", (app, options) => {
  if ( !game.user.isGM ) return;
  options.push({
    label: "BBLORE.Lock.LockText", icon: "fa-solid fa-lock",
    visible: li => { const e = entryFor(li); return !!e && !isJournalLocked(e); },
    onClick: (event, li) => confirmLock([entryFor(li)])
  }, {
    label: "BBLORE.Lock.UnlockText", icon: "fa-solid fa-lock-open",
    visible: li => { const e = entryFor(li); return !!e && hasLocks(e); },
    onClick: (event, li) => confirmUnlock([entryFor(li)])
  });
});

Hooks.on("renderJournalDirectory", (app, html) => {
  if ( !game.user.isGM ) return;
  for ( const li of html.querySelectorAll("[data-entry-id]") ) {
    const entry = game.journal.get(li.dataset.entryId);
    if ( !entry || !isJournalLocked(entry) || li.querySelector(".bb-lore-lock-icon") ) continue;
    const icon = document.createElement("i");
    icon.className = "fa-solid fa-lock bb-lore-lock-icon";
    icon.dataset.tooltip = L("IsLocked");
    li.append(icon);
  }
});
Hooks.on("updateJournalEntry", (entry, changes) => {
  const flags = changes.flags?.[MODULE];
  if ( game.user.isGM && flags && ("locked" in flags) ) refreshDirectory();
});
