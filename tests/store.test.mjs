import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Store } from "../js/store.js";
import { createMockGitHub } from "./mock-github.mjs";

const catalogue = JSON.parse(readFileSync(new URL("../data/catalogue.json", import.meta.url), "utf8"));
// Fixed test inventory, independent of the live data/inventory.json: bottles and liqueurs
// available, fresh ingredients and mixers unavailable and unconfirmed.
const defaultInventory = JSON.stringify({ schemaVersion: 1, updatedAt: "2026-12-11T21:00:00Z", items: catalogue.stockItems.map((s) => ({
  id: s.id, name: s.name, available: s.section === "alcoholic", confirmed: s.section === "alcoholic", quantity: null })) }, null, 2);
const PATH = "data/inventory.json";

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), dump: () => m };
}

function setup({ files = { [PATH]: defaultInventory }, canWrite = true, local = memStorage(), session = memStorage() } = {}) {
  const gh = createMockGitHub({ files, canWrite });
  const fetchImpl = async (url, opts) => {
    if (String(url).startsWith("data/inventory.json")) {
      return { ok: true, status: 200, json: async () => JSON.parse(defaultInventory), text: async () => defaultInventory };
    }
    return gh.fetchImpl(url, opts);
  };
  local.setItem("hcb.config", JSON.stringify({ owner: "me", repo: "home-cocktail-book", branch: "main", path: PATH }));
  const store = new Store({ catalogue, local, session, fetchImpl, location: { hostname: "localhost", pathname: "/" } });
  const toasts = [];
  store.addEventListener("toast", (e) => toasts.push(e.detail.message));
  return { gh, store, local, session, toasts };
}

test("browsing works without a token (falls back to the published file)", async () => {
  const { store } = setup();
  await store.load();
  assert.equal(store.snapshot.source, "site"); // mock repo is private → unauthenticated API fails
  assert.equal(store.value("campari").available, true);
  assert.equal(store.sync.status, "readonly");
});

test("connect validates the token, keeps it in sessionStorage only, and never in errors", async () => {
  const { store, gh, session, local } = setup();
  assert.equal(await store.connect("github_pat_WRONG_000000000000"), false);
  assert.equal(store.auth.status, "error");
  assert.match(store.auth.message, /rejected/);
  assert.ok(!store.auth.message.includes("WRONG"));
  assert.equal(session.getItem("hcb.token"), null);

  assert.equal(await store.connect(gh.token), true);
  assert.equal(store.auth.status, "connected");
  assert.equal(store.auth.login, "tester");
  assert.equal(session.getItem("hcb.token"), gh.token);
  assert.equal(local.getItem("hcb.token"), null, "not in localStorage by default");
  assert.equal(store.snapshot.source, "github");

  store.disconnect();
  assert.equal(session.getItem("hcb.token"), null);
  assert.equal(store.hasToken, false);
});

test("save sends the SHA, updates the file and the snapshot", async () => {
  const { store, gh } = setup();
  await store.connect(gh.token);
  const sha0 = store.snapshot.sha;
  store.setItem("lime", { available: true });
  store.setItem("simple_syrup", { available: true, quantity: "500 ml" });
  assert.equal(store.dirtyCount, 2);
  assert.equal(store.results.get("daiquiri").status, "available");
  assert.equal(await store.save(), true);
  assert.equal(store.dirtyCount, 0);
  assert.notEqual(store.snapshot.sha, sha0);
  const remote = gh.read(PATH);
  assert.equal(remote.items.find((i) => i.id === "lime").available, true);
  assert.equal(remote.items.find((i) => i.id === "lime").confirmed, true);
  assert.equal(remote.items.find((i) => i.id === "simple_syrup").quantity, "500 ml");
  assert.ok(remote.updatedAt);
  assert.equal(store.sync.status, "saved");
});

test("reload / another session sees saved data (persistence)", async () => {
  const { store, gh } = setup();
  await store.connect(gh.token);
  store.setItem("campari", { available: false });
  await store.save();
  const other = setup({ files: { [PATH]: JSON.stringify(gh.read(PATH)) } });
  await other.store.connect(other.gh.token);
  assert.equal(other.store.value("campari").available, false);
  assert.equal(other.store.results.get("negroni").status, "missing");
});

test("concurrent edit on a different item merges without losing either change", async () => {
  const { store, gh, toasts } = setup();
  await store.connect(gh.token);
  gh.externalWrite(PATH, (doc) => { doc.items.find((i) => i.id === "lemon").available = true; doc.items.find((i) => i.id === "lemon").confirmed = true; });
  store.setItem("lime", { available: true });
  assert.equal(await store.save(), true);
  const remote = gh.read(PATH);
  assert.equal(remote.items.find((i) => i.id === "lemon").available, true, "other device's change kept");
  assert.equal(remote.items.find((i) => i.id === "lime").available, true, "my change saved");
  assert.ok(toasts.some((t) => /Merged/.test(t)));
});

test("concurrent edit on the SAME item stops and asks — never silently overwrites", async () => {
  const { store, gh } = setup();
  await store.connect(gh.token);
  gh.externalWrite(PATH, (doc) => { Object.assign(doc.items.find((i) => i.id === "campari"), { available: true, quantity: "new bottle" }); });
  store.setItem("campari", { available: false });
  assert.equal(await store.save(), false);
  assert.equal(store.sync.status, "conflict");
  assert.equal(store.conflict.items[0].id, "campari");
  assert.equal(gh.read(PATH).items.find((i) => i.id === "campari").quantity, "new bottle", "remote untouched");

  // keep theirs → nothing to save, local view shows theirs
  store.resolveConflict(new Map([["campari", "theirs"]]));
  assert.equal(store.dirtyCount, 0);
  assert.equal(store.value("campari").quantity, "new bottle");
});

test("conflict resolved as 'mine' is saved on top of the newest version", async () => {
  const { store, gh } = setup();
  await store.connect(gh.token);
  gh.externalWrite(PATH, (doc) => { doc.items.find((i) => i.id === "cola").available = true; });
  store.setItem("cola", { available: true, quantity: "2 cans" });
  await store.save();
  assert.equal(store.sync.status, "conflict");
  store.resolveConflict(new Map([["cola", "mine"]]));
  assert.equal(await store.save(), true);
  assert.equal(gh.read(PATH).items.find((i) => i.id === "cola").quantity, "2 cans");
});

test("unsaved changes survive a page refresh and are saved after reconnecting", async () => {
  const local = memStorage();
  const first = setup({ local });
  await first.store.load(); // read-only
  first.store.setItem("lime", { available: true });
  assert.equal(first.store.sync.status, "local");
  const second = setup({ local, files: { [PATH]: defaultInventory } });
  assert.equal(second.store.dirtyCount, 1);
  await second.store.connect(second.gh.token);
  await second.store.save();
  assert.equal(second.gh.read(PATH).items.find((i) => i.id === "lime").available, true);
  assert.equal(local.getItem("hcb.pending"), null);
});

test("write permission errors are explained and changes are kept", async () => {
  const { store, gh } = setup({ canWrite: false });
  await store.connect(gh.token);
  store.setItem("lime", { available: true });
  assert.equal(await store.save(), false);
  assert.equal(store.sync.status, "error");
  assert.match(store.sync.message, /Read and write/);
  assert.equal(store.dirtyCount, 1);
});

test("missing remote file can be created from defaults", async () => {
  const { store, gh } = setup({ files: {} });
  await store.connect(gh.token);
  assert.equal(store.remoteMissing, true);
  assert.equal(store.sync.status, "missing");
  assert.equal(await store.createRemoteFile(), true);
  assert.ok(gh.has(PATH));
  assert.equal(store.remoteMissing, false);
});

test("backup export → import round-trip, with alias resolution and unknowns reported", async () => {
  const { store, gh } = setup();
  await store.connect(gh.token);
  const backup = store.exportBackup();
  assert.equal(backup.items.length, catalogue.stockItems.length);
  const report = store.importBackup({ items: [
    { name: "Kahlua - Coffee Liqueur", available: false },
    { id: "lime", available: true, quantity: "6" },
    { name: "Mystery Bottle", available: true },
  ] });
  assert.equal(report.recognised, 2);
  assert.equal(report.changed, 2);
  assert.deepEqual(report.unknown, ["Mystery Bottle"]);
  assert.equal(store.value("kahlua").available, false);
  assert.throws(() => store.importBackup({ nope: true }), /no “items” list/);
});

test("legacy demerara_syrup in inventory/backup merges into simple_syrup", async () => {
  const legacy = JSON.parse(defaultInventory);
  legacy.items = legacy.items.filter((i) => i.id !== "simple_syrup");
  legacy.items.push({ id: "simple_syrup", name: "Simple Syrup", available: false, confirmed: true, quantity: null });
  legacy.items.push({ id: "demerara_syrup", name: "Demerara Syrup", available: true, confirmed: true, quantity: "300 ml" });
  const { store, gh } = setup({ files: { [PATH]: JSON.stringify(legacy) } });
  await store.connect(gh.token);
  assert.equal(store.value("simple_syrup").available, true);
  assert.equal(store.value("simple_syrup").quantity, "300 ml");
  store.setItem("lime", { available: true });
  await store.save();
  const saved = gh.read(PATH);
  assert.ok(!saved.items.some((i) => i.id === "demerara_syrup"), "retired id not written back");
  const r = store.importBackup({ items: [{ id: "demerara_syrup", available: false }] });
  assert.equal(r.recognised, 1);
});

test("retired inventory items are dropped from the file on the next save", async () => {
  const legacy = JSON.parse(defaultInventory);
  legacy.items.push({ id: "agave_syrup", name: "Agave Syrup", available: true });
  const { store, gh } = setup({ files: { [PATH]: JSON.stringify(legacy) } });
  await store.connect(gh.token);
  store.setItem("lime", { available: true });
  await store.save();
  const ids = gh.read(PATH).items.map((i) => i.id);
  assert.ok(!ids.includes("agave_syrup"));
});

test("made stars: only with a token, saved to GitHub, survive reload, merge with other devices", async () => {
  const { store, gh } = setup();
  await store.load();
  assert.equal(store.setMade("negroni", true), false, "read-only: cannot star");
  await store.connect(gh.token);
  assert.equal(store.isMade("negroni"), false);
  assert.equal(store.setMade("negroni", true), true);
  assert.equal(store.isMade("negroni"), true);
  assert.equal(store.dirtyCount, 1);
  assert.equal(await store.save(), true);
  assert.deepEqual(gh.read(PATH).made, ["negroni"]);
  // another device stars a different cocktail; ours still merges cleanly
  gh.externalWrite(PATH, (doc) => { doc.made = [...doc.made, "mojito"].sort(); });
  store.setMade("daiquiri", true);
  store.setMade("negroni", false);
  assert.equal(await store.save(), true);
  assert.deepEqual(gh.read(PATH).made, ["daiquiri", "mojito"]);
  // a fresh session sees the stars
  const other = setup({ files: { [PATH]: JSON.stringify(gh.read(PATH)) } });
  await other.store.connect(other.gh.token);
  assert.equal(other.store.isMade("mojito"), true);
  assert.equal(other.store.isMade("negroni"), false);
});
