// Application state: catalogue + shared inventory + GitHub sync.
// Inventory edits are tracked per item as {from, to} so concurrent edits on
// other devices can be merged item-by-item instead of overwritten.

import { buildIndex, availableIngredientSet, evaluateAll, resolveStockItem } from "./matching.js";
import { GitHubClient, GitHubError, detectPagesRepo } from "./github.js";

const KEYS = { token: "hcb.token", config: "hcb.config", pending: "hcb.pending" };
const SAVE_DELAY_MS = 1200;
const SCHEMA_VERSION = 1;
export const MAX_RATING = 3;
// Cocktails starred under the old yes/no "made" mark become this rating.
const LEGACY_MADE_RATING = 2;

const cleanRating = (n) => {
  const r = Math.round(Number(n));
  return Number.isFinite(r) ? Math.min(MAX_RATING, Math.max(0, r)) : 0;
};

const blankValue = () => ({ available: false, confirmed: false, quantity: null });
const normQty = (q) => {
  if (q === undefined || q === null) return null;
  const s = String(q).trim().slice(0, 40);
  return s ? s : null;
};
const cleanValue = (v = {}) => ({ available: Boolean(v.available), confirmed: Boolean(v.confirmed), quantity: normQty(v.quantity) });
export const sameValue = (a, b) => a.available === b.available && a.confirmed === b.confirmed && normQty(a.quantity) === normQty(b.quantity);

function safeStorage(s) {
  return {
    get(k) { try { return s?.getItem(k) ?? null; } catch { return null; } },
    set(k, v) { try { s?.setItem(k, v); } catch { /* storage full or blocked */ } },
    remove(k) { try { s?.removeItem(k); } catch { /* ignore */ } },
  };
}

export class Store extends EventTarget {
  #token = null;
  #saveTimer = null;
  #saving = false;
  #saveAgain = false;

  constructor({ catalogue, siteInventoryUrl = "data/inventory.json", local = globalThis.localStorage, session = globalThis.sessionStorage, fetchImpl, location = globalThis.location } = {}) {
    super();
    this.index = buildIndex(catalogue);
    this.catalogue = catalogue;
    this.siteInventoryUrl = siteInventoryUrl;
    this.local = safeStorage(local);
    this.session = safeStorage(session);
    this.fetchImpl = fetchImpl || globalThis.fetch?.bind(globalThis);

    const detected = detectPagesRepo(location);
    const saved = this.#readJSON(this.local.get(KEYS.config)) || {};
    this.config = {
      owner: saved.owner ?? detected?.owner ?? "",
      repo: saved.repo ?? detected?.repo ?? "",
      branch: saved.branch || "main",
      path: saved.path || "data/inventory.json",
    };
    this.detected = detected;

    this.snapshot = { values: new Map(), ratings: new Map(), extras: [], updatedAt: null, sha: null, source: "none", loadedAt: null };
    this.changes = new Map(); // stock id -> {from, to}
    this.ratingChanges = new Map(); // cocktail id -> {from: 0..3, to: 0..3}  (star rating; 0 = none)
    this.remoteMissing = false;
    this.conflict = null; // {items:[{id, mine, theirs}], remote}
    this.sync = { status: "loading", message: "", at: null };
    this.auth = { status: "disconnected", login: null, message: "", remember: false };

    this.#restorePending();
    this.#recompute();
  }

  // ------------------------------------------------------------ helpers
  #readJSON(text) { try { return text ? JSON.parse(text) : null; } catch { return null; } }
  #emit(reason) { this.dispatchEvent(new CustomEvent("change", { detail: { reason } })); }
  toast(message, tone = "info") { this.dispatchEvent(new CustomEvent("toast", { detail: { message, tone } })); }
  #setSync(status, message = "") { this.sync = { status, message, at: new Date() }; }

  #client(withToken = true) {
    return new GitHubClient({ ...this.config, token: withToken ? this.#token : null, fetchImpl: this.fetchImpl });
  }

  get connected() { return this.auth.status === "connected"; }
  get hasToken() { return Boolean(this.#token); }
  get dirtyCount() { return this.changes.size + this.ratingChanges.size; }

  /** Star rating of a cocktail, 0 (none) to 3. */
  rating(id) {
    const ch = this.ratingChanges.get(id);
    return ch ? ch.to : this.snapshot.ratings.get(id) || 0;
  }
  get ratedCount() { return this.catalogue.cocktails.filter((c) => this.rating(c.id) > 0).length; }
  /** Only the admin (connected with a GitHub token that can write) sets ratings. */
  get canRate() { return this.connected; }

  /** Effective value of a stock item (snapshot + local change). */
  value(id) {
    const ch = this.changes.get(id);
    if (ch) return ch.to;
    return this.snapshot.values.get(id) || blankValue();
  }
  isDirty(id) { return this.changes.has(id); }

  #recompute() {
    this.available = availableIngredientSet(this.index, (id) => this.value(id).available);
    this.results = evaluateAll(this.index, this.available);
  }

  // ------------------------------------------------------------ inventory documents
  /** Parse an inventory.json document into snapshot form. Unknown items are kept untouched. */
  #parseDoc(doc) {
    if (!doc || typeof doc !== "object") throw new GitHubError("Inventory file has an unexpected format.", { kind: "invalid" });
    const list = Array.isArray(doc.items) ? doc.items : Array.isArray(doc) ? doc : null;
    if (!list) throw new GitHubError("Inventory file has no “items” list.", { kind: "invalid" });
    const values = new Map();
    const extras = [];
    const merged = [];
    const mergedStock = this.catalogue.mergedStock || {};
    const retired = new Set(this.catalogue.retiredStock || []);
    for (const item of list) {
      if (item && retired.has(item.id)) continue; // removed from the inventory: not written back
      if (item && this.index.stockById.has(item.id)) values.set(item.id, cleanValue(item));
      else if (item && this.index.stockById.has(mergedStock[item.id])) merged.push(item);
      else if (item) extras.push(item);
    }
    // Retired items (e.g. Demerara Syrup → Simple / Demerara Syrup): available if either was.
    for (const item of merged) {
      const id = mergedStock[item.id];
      const cur = values.get(id) || blankValue();
      const old = cleanValue(item);
      values.set(id, cleanValue({
        available: cur.available || old.available,
        confirmed: cur.confirmed || old.confirmed,
        quantity: cur.quantity || old.quantity,
      }));
    }
    for (const s of this.catalogue.stockItems) if (!values.has(s.id)) values.set(s.id, blankValue());
    return { values, ratings: this.#parseRatings(doc), extras, updatedAt: doc.updatedAt || null };
  }

  /** `ratings` {id: 1..3}; older files only have `made` (yes/no stars), which become 2 stars. */
  #parseRatings(doc) {
    const ratings = new Map();
    if (doc.ratings && typeof doc.ratings === "object" && !Array.isArray(doc.ratings)) {
      for (const [id, n] of Object.entries(doc.ratings)) { const r = cleanRating(n); if (r) ratings.set(id, r); }
    } else if (Array.isArray(doc.made)) {
      for (const id of doc.made) if (typeof id === "string") ratings.set(id, LEGACY_MADE_RATING);
    }
    return ratings;
  }

  #buildDoc(values, updatedAt, ratings = this.#effectiveRatings()) {
    const ids = [...ratings.keys()].filter((id) => ratings.get(id) > 0).sort();
    return {
      schemaVersion: SCHEMA_VERSION,
      updatedAt,
      items: [
        ...this.catalogue.stockItems.map((s) => ({ id: s.id, name: s.name, ...cleanValue(values.get(s.id)) })),
        ...this.snapshot.extras,
      ],
      ratings: Object.fromEntries(ids.map((id) => [id, ratings.get(id)])),
      // Kept for older copies of the site still open somewhere: they read stars from here.
      made: ids,
    };
  }

  #effectiveRatings() {
    const ratings = new Map(this.snapshot.ratings);
    for (const [id, ch] of this.ratingChanges) { if (ch.to) ratings.set(id, ch.to); else ratings.delete(id); }
    return ratings;
  }

  #effectiveValues() {
    const map = new Map();
    for (const s of this.catalogue.stockItems) map.set(s.id, this.value(s.id));
    return map;
  }

  // ------------------------------------------------------------ pending (unsaved) changes survive refresh
  #persistPending() {
    if (!this.dirtyCount) { this.local.remove(KEYS.pending); return; }
    const changes = {};
    for (const [id, ch] of this.changes) changes[id] = ch;
    const ratings = {};
    for (const [id, ch] of this.ratingChanges) ratings[id] = ch;
    this.local.set(KEYS.pending, JSON.stringify({ savedAt: new Date().toISOString(), changes, ratings }));
  }
  #restorePending() {
    const data = this.#readJSON(this.local.get(KEYS.pending));
    for (const [id, ch] of Object.entries(data?.changes || {})) {
      if (this.index.stockById.has(id) && ch?.from && ch?.to) this.changes.set(id, { from: cleanValue(ch.from), to: cleanValue(ch.to) });
    }
    for (const [id, ch] of Object.entries(data?.ratings || {})) {
      if (this.index.cocktailById.has(id) && ch && "to" in ch) this.ratingChanges.set(id, { from: cleanRating(ch.from), to: cleanRating(ch.to) });
    }
    // Unsaved yes/no stars from before ratings existed.
    for (const [id, ch] of Object.entries(data?.made || {})) {
      if (this.index.cocktailById.has(id) && typeof ch?.to === "boolean") {
        this.ratingChanges.set(id, { from: ch.from ? LEGACY_MADE_RATING : 0, to: ch.to ? LEGACY_MADE_RATING : 0 });
      }
    }
  }

  /**
   * Re-base local changes onto a newer remote snapshot.
   * - remote already equals my value → change dropped
   * - remote unchanged from my base → change kept
   * - remote changed to something else → conflict (never silently overwritten)
   */
  #rebase(remoteValues, remoteRatings = new Map()) {
    // Ratings: if the other device set the same value, drop mine; otherwise the latest edit (mine) applies.
    for (const [id, ch] of this.ratingChanges) {
      const theirs = remoteRatings.get(id) || 0;
      if (theirs === ch.to) this.ratingChanges.delete(id);
      else ch.from = theirs;
    }
    const conflicts = [];
    for (const [id, ch] of this.changes) {
      const theirs = remoteValues.get(id) || blankValue();
      if (sameValue(theirs, ch.to)) this.changes.delete(id);
      else if (sameValue(theirs, ch.from)) { /* clean rebase */ }
      else conflicts.push({ id, mine: ch.to, theirs, base: ch.from });
    }
    return conflicts;
  }

  // ------------------------------------------------------------ loading
  async #fetchSiteInventory() {
    const res = await this.fetchImpl(`${this.siteInventoryUrl}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new GitHubError(`Couldn't load ${this.siteInventoryUrl} (${res.status}).`, { kind: "network" });
    return res.json();
  }

  /** Fetch the newest inventory. Returns {doc, sha, source, missing}. */
  async #fetchRemote() {
    const cfgOk = this.#client().configured;
    if (cfgOk && this.#token) {
      const r = await this.#client().readJson();
      if (r.notFound) return { doc: await this.#fetchSiteInventory(), sha: null, source: "default", missing: true };
      return { doc: r.json, sha: r.sha, source: "github" };
    }
    // Public repo: read the live file without a token. A private repo answers 404,
    // which is remembered for this tab so browsing doesn't repeat a failing request.
    const noPublicKey = `hcb.noPublic:${this.config.owner}/${this.config.repo}`;
    if (cfgOk && !this.session.get(noPublicKey)) {
      try {
        const r = await this.#client(false).readJson();
        if (!r.notFound) return { doc: r.json, sha: r.sha, source: "github-public" };
        this.session.set(noPublicKey, "1");
      } catch { /* rate limit or offline → fall back to the published copy */ }
    }
    return { doc: await this.#fetchSiteInventory(), sha: null, source: "site" };
  }

  #applyRemote(remote) {
    const parsed = this.#parseDoc(remote.doc);
    const conflicts = this.#rebase(parsed.values, parsed.ratings);
    this.snapshot = { ...parsed, sha: remote.sha, source: remote.source, loadedAt: new Date() };
    this.remoteMissing = Boolean(remote.missing);
    return conflicts;
  }

  async load({ quiet = false } = {}) {
    if (!quiet) { this.#setSync("loading"); this.#emit("sync"); }
    try {
      const remote = await this.#fetchRemote();
      if (quiet && remote.sha && remote.sha === this.snapshot.sha) return false;
      const before = this.snapshot.sha;
      const conflicts = this.#applyRemote(remote);
      this.#persistPending();
      if (conflicts.length) {
        this.conflict = { items: conflicts };
        this.#setSync("conflict", "Some items were changed on another device.");
      } else {
        this.conflict = null;
        this.#setSync(this.#idleStatus());
        if (this.dirtyCount && this.connected) this.scheduleSave(200);
      }
      this.#recompute();
      this.#emit("load");
      if (quiet && before && before !== remote.sha) this.toast("Inventory updated from another device.");
      return true;
    } catch (err) {
      this.#handleError(err);
      if (!this.snapshot.loadedAt) {
        // Last resort so the menu still works offline.
        try {
          const conflicts = this.#applyRemote({ doc: await this.#fetchSiteInventory(), sha: null, source: "site" });
          if (conflicts.length) this.conflict = { items: conflicts };
          this.#recompute();
        } catch { /* nothing else to try */ }
      }
      this.#emit("error");
      return false;
    }
  }

  #idleStatus() {
    if (this.dirtyCount) return this.connected ? "pending" : "local";
    if (this.remoteMissing) return "missing";
    return this.connected ? "synced" : "readonly";
  }

  #handleError(err) {
    const msg = err instanceof GitHubError ? err.message : "Something went wrong. Please try again.";
    if (err instanceof GitHubError && err.kind === "auth") {
      this.auth = { ...this.auth, status: "error", message: msg };
    }
    this.#setSync("error", msg);
  }

  // ------------------------------------------------------------ editing
  /** Change one stock item. Toggling availability also marks it confirmed. */
  setItem(id, patch, { save = true } = {}) {
    if (!this.index.stockById.has(id)) return;
    const current = this.value(id);
    const next = cleanValue({ ...current, ...patch, ...("available" in patch ? { confirmed: true } : {}) });
    const base = this.snapshot.values.get(id) || blankValue();
    if (sameValue(next, base)) this.changes.delete(id);
    else this.changes.set(id, { from: base, to: next });
    this.#persistPending();
    this.#recompute();
    if (!this.#saving && this.sync.status !== "conflict") this.#setSync(this.#idleStatus());
    this.#emit("edit");
    if (save) this.scheduleSave();
  }

  discardChanges() {
    this.changes.clear();
    this.ratingChanges.clear();
    this.conflict = null;
    this.#persistPending();
    this.#recompute();
    this.#setSync(this.#idleStatus());
    this.#emit("discard");
  }

  scheduleSave(delay = SAVE_DELAY_MS) {
    if (!this.connected) return;
    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => this.save(), delay);
  }

  #commitMessage(sending, sendingRatings = new Map()) {
    const parts = [...sending.keys()].map((id) => {
      const s = this.index.stockById.get(id);
      const to = sending.get(id).to;
      return `${s.name}: ${to.available ? "available" : "unavailable"}${to.quantity ? ` (${to.quantity})` : ""}`;
    });
    for (const [id, ch] of sendingRatings) parts.push(`${ch.to ? "★".repeat(ch.to) : "☆"} ${this.index.cocktailById.get(id)?.name || id}`);
    const head = parts.slice(0, 3).join("; ");
    return `Inventory — ${head}${parts.length > 3 ? `; +${parts.length - 3} more` : ""}`;
  }

  /** Set a cocktail's star rating (0 clears it). Admin only: needs a connected GitHub token. */
  setRating(id, stars) {
    if (!this.index.cocktailById.has(id) || !this.canRate) return false;
    const to = cleanRating(stars);
    const base = this.snapshot.ratings.get(id) || 0;
    if (to === base) this.ratingChanges.delete(id);
    else this.ratingChanges.set(id, { from: base, to });
    this.#persistPending();
    if (!this.#saving && this.sync.status !== "conflict") this.#setSync(this.#idleStatus());
    this.#emit("rating");
    this.scheduleSave();
    return true;
  }

  async save() {
    clearTimeout(this.#saveTimer);
    if (!this.connected) { this.#setSync(this.#idleStatus()); this.#emit("sync"); return false; }
    if (this.conflict) return false;
    if (this.#saving) { this.#saveAgain = true; return false; }
    if (!this.dirtyCount && !this.remoteMissing) { this.#setSync(this.#idleStatus()); this.#emit("sync"); return true; }

    this.#saving = true;
    this.#setSync("saving");
    this.#emit("sync");
    let ok = false;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const sending = new Map(this.changes);
        const sendingRatings = new Map(this.ratingChanges);
        const values = new Map(this.snapshot.values);
        for (const [id, ch] of sending) values.set(id, ch.to);
        const ratings = new Map(this.snapshot.ratings);
        for (const [id, ch] of sendingRatings) { if (ch.to) ratings.set(id, ch.to); else ratings.delete(id); }
        const doc = this.#buildDoc(values, new Date().toISOString(), ratings);
        try {
          const msg = sending.size || sendingRatings.size ? this.#commitMessage(sending, sendingRatings) : "Create inventory file";
          const sha = await this.#client().writeJson(doc, this.snapshot.sha, msg);
          // success: promote sent values into the snapshot
          this.snapshot = { ...this.snapshot, values, ratings, updatedAt: doc.updatedAt, sha, source: "github", loadedAt: new Date() };
          this.remoteMissing = false;
          for (const [id, ch] of sending) {
            const now = this.changes.get(id);
            if (now === ch) this.changes.delete(id);
            else if (now) now.from = values.get(id); // edited again while saving
          }
          for (const [id, ch] of sendingRatings) {
            const now = this.ratingChanges.get(id);
            if (now === ch) this.ratingChanges.delete(id);
            else if (now) now.from = ratings.get(id) || 0;
          }
          ok = true;
          break;
        } catch (err) {
          if (!(err instanceof GitHubError && err.kind === "conflict")) throw err;
          // Someone else saved first. Fetch, merge item-by-item, retry if clean.
          const remote = await this.#fetchRemote();
          const conflicts = this.#applyRemote(remote);
          if (conflicts.length) {
            this.conflict = { items: conflicts };
            this.#persistPending();
            this.#recompute();
            this.#setSync("conflict", "Some items were changed on another device.");
            this.toast("Another device changed the same items — choose which version to keep.", "warn");
            return false;
          }
          if (!this.dirtyCount) { ok = true; break; } // their version already matches ours
          this.toast("Merged with changes made on another device.");
        }
      }
      if (!ok) throw new GitHubError("Couldn't save after several attempts because the file keeps changing. Try Reload.", { kind: "conflict" });
      this.#persistPending();
      this.#recompute();
      this.#setSync(this.dirtyCount ? "pending" : "saved");
      return true;
    } catch (err) {
      this.#persistPending();
      this.#handleError(err);
      return false;
    } finally {
      this.#saving = false;
      this.#emit("sync");
      if (this.#saveAgain) { this.#saveAgain = false; if (this.dirtyCount && !this.conflict) this.scheduleSave(100); }
    }
  }

  /** choices: Map id -> "mine" | "theirs" (default theirs). */
  resolveConflict(choices) {
    if (!this.conflict) return;
    for (const { id, theirs } of this.conflict.items) {
      const pick = choices.get(id) || "theirs";
      const ch = this.changes.get(id);
      if (!ch) continue;
      if (pick === "theirs") this.changes.delete(id);
      else ch.from = theirs; // keep mine, now based on the newest remote value
    }
    this.conflict = null;
    this.#persistPending();
    this.#recompute();
    this.#setSync(this.#idleStatus());
    this.#emit("resolve");
    if (this.dirtyCount) this.scheduleSave(100);
  }

  /** Create data/inventory.json in the repository from the current state. */
  async createRemoteFile() {
    if (!this.remoteMissing) return;
    return this.save();
  }

  // ------------------------------------------------------------ auth
  async connect(token, { remember = false } = {}) {
    const t = String(token || "").trim();
    if (!t) { this.auth = { ...this.auth, status: "error", message: "Paste a token first." }; this.#emit("auth"); return false; }
    this.auth = { ...this.auth, status: "connecting", message: "" };
    this.#emit("auth");
    const prev = this.#token;
    this.#token = t;
    try {
      const info = await this.#client().validate();
      this.session.set(KEYS.token, t);
      if (remember) this.local.set(KEYS.token, t); else this.local.remove(KEYS.token);
      this.auth = { status: "connected", login: info.login, repo: info.repoFullName, private: info.private, message: "", remember };
      this.#emit("auth");
      await this.load();
      return true;
    } catch (err) {
      this.#token = prev && prev !== t ? prev : null;
      if (!this.#token) { this.session.remove(KEYS.token); this.local.remove(KEYS.token); }
      const message = err instanceof GitHubError ? err.message : "Couldn't validate the token.";
      this.auth = { ...this.auth, status: "error", login: null, message };
      this.#emit("auth");
      return false;
    }
  }

  /** Restore a token from this tab's session (or "remember on this device"). */
  async restore() {
    const fromSession = this.session.get(KEYS.token);
    const fromLocal = this.local.get(KEYS.token);
    const token = fromSession || fromLocal;
    if (!token) { await this.load(); return; }
    this.#token = token;
    this.auth = { ...this.auth, status: "connecting", remember: Boolean(fromLocal) };
    this.#emit("auth");
    try {
      const info = await this.#client().validate();
      this.auth = { status: "connected", login: info.login, repo: info.repoFullName, private: info.private, message: "", remember: Boolean(fromLocal) };
    } catch (err) {
      const message = err instanceof GitHubError ? err.message : "Couldn't validate the saved token.";
      if (err instanceof GitHubError && err.kind === "auth") { this.#forgetToken(); }
      this.auth = { ...this.auth, status: "error", message };
    }
    this.#emit("auth");
    await this.load();
  }

  #forgetToken() {
    this.#token = null;
    this.session.remove(KEYS.token);
    this.local.remove(KEYS.token);
  }

  disconnect() {
    clearTimeout(this.#saveTimer);
    this.#forgetToken();
    this.auth = { status: "disconnected", login: null, message: "", remember: false };
    this.#setSync(this.#idleStatus());
    this.#emit("auth");
  }

  setConfig(cfg) {
    this.config = {
      owner: String(cfg.owner ?? this.config.owner).trim(),
      repo: String(cfg.repo ?? this.config.repo).trim(),
      branch: String(cfg.branch ?? this.config.branch).trim() || "main",
      path: String(cfg.path ?? this.config.path).trim().replace(/^\/+/, "") || "data/inventory.json",
    };
    this.local.set(KEYS.config, JSON.stringify(this.config));
    this.#emit("config");
  }

  async applyConfig(cfg) {
    this.setConfig(cfg);
    if (this.#token) return this.connect(this.#token, { remember: this.auth.remember });
    return this.load();
  }

  // ------------------------------------------------------------ backup
  exportBackup() {
    const doc = this.#buildDoc(this.#effectiveValues(), new Date().toISOString());
    return { app: "Home Cocktail Book", kind: "inventory-backup", exportedAt: doc.updatedAt, ...doc };
  }

  /** Apply a backup as local changes (then saved like any edit). */
  importBackup(json) {
    const list = Array.isArray(json?.items) ? json.items : Array.isArray(json?.inventory?.items) ? json.inventory.items : Array.isArray(json) ? json : null;
    if (!list) throw new Error("This file doesn't look like an inventory backup (no “items” list).");
    const report = { recognised: 0, changed: 0, unknown: [] };
    for (const entry of list) {
      const id = resolveStockItem(entry, this.index);
      if (!id) { report.unknown.push(String(entry?.name ?? entry?.id ?? "?")); continue; }
      report.recognised++;
      const before = this.value(id);
      const patch = { available: Boolean(entry.available), quantity: entry.quantity ?? null, confirmed: entry.confirmed ?? true };
      const next = cleanValue({ ...before, ...patch });
      if (!sameValue(before, next)) { this.#forceValue(id, next); report.changed++; }
    }
    if (Array.isArray(json?.made) || (json?.ratings && typeof json.ratings === "object")) {
      const want = this.#parseRatings(json);
      for (const c of this.catalogue.cocktails) {
        const base = this.snapshot.ratings.get(c.id) || 0;
        const to = want.get(c.id) || 0;
        if (to === base) this.ratingChanges.delete(c.id);
        else this.ratingChanges.set(c.id, { from: base, to });
      }
    }
    if (!report.recognised) throw new Error("No items in this file match the inventory.");
    this.#persistPending();
    this.#recompute();
    this.#setSync(this.#idleStatus());
    this.#emit("import");
    this.scheduleSave(300);
    return report;
  }

  #forceValue(id, next) {
    const base = this.snapshot.values.get(id) || blankValue();
    if (sameValue(next, base)) this.changes.delete(id);
    else this.changes.set(id, { from: base, to: next });
  }
}
