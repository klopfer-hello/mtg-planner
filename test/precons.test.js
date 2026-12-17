// Official precons from MTGJSON (lib/precons.js), offline: index + set names, search, one deck with exact
// printings (the fixture cards; Scryfall stubbed) and its decklist text, the list import of that text (cards + built deck), caching, errors.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { addCardList, resolveCardList } from "../lib/listimport.js";
import { preconDeck, preconText, searchPrecons } from "../lib/precons.js";
import { ID, SCRYFALL_CARDS, seedCards, stubScryfall, tempDb } from "./fixtures.js";
import { stubWeb } from "./helpers/web.js";

const card = (id) => SCRYFALL_CARDS.find((c) => c.id === id);
const mj = (id, count, extra = {}) => ({ name: card(id).name, count, setCode: card(id).set.toUpperCase(), number: card(id).collector_number, isFoil: false, ...extra });

const INDEX = { data: [
  { fileName: "OldAngels_C21", name: "Old Angels", code: "C21", type: "Commander Deck", releaseDate: "2021-04-23" },
  { fileName: "WeAreTheBorg_TRC", name: "We Are the Borg", code: "TRC", type: "Commander Deck", releaseDate: "2026-11-13" },
  { fileName: "BoltStarter_M10", name: "Bolt Starter", code: "M10", type: "Theme Deck", releaseDate: "2009-07-17" },
  { fileName: "StarTrekBolts_SLD", name: "Star Trek: Bolts", code: "SLD", type: "Secret Lair Drop", releaseDate: "2026-12-01" },
] };
const SETS = { data: [{ code: "TRC", name: "Star Trek Commander" }, { code: "C21", name: "Commander 2021" }] };
const BORG = { data: {
  commander: [mj(ID.atraxa, 1, { isFoil: true })],
  mainBoard: [mj(ID.sol, 1), mj(ID.lightning, 2), mj(ID.forest, 3)],
  sideBoard: [], tokens: [{ name: "Drone", count: 1 }],
} };

let ctx, web, scry;
before(() => {
  ctx = tempDb();
  seedCards(ctx.db);
  scry = stubScryfall();
  const scryfall = globalThis.fetch;
  web = stubWeb([
    [/api\.scryfall\.com/, (u, init) => scryfall(u.href, init)],
    [/DeckList\.json$/, () => INDEX], [/SetList\.json$/, () => SETS], [/decks\/WeAreTheBorg_TRC\.json$/, () => BORG],
  ]);
});
after(() => { web.restore(); scry.restore(); ctx.cleanup(); });

test("search: every word in name, set name, code or type; Commander decks first, Secret Lairs last, newest first; cached a day", async () => {
  const all = await searchPrecons(ctx.db, "");
  assert.deepEqual(all.decks.map((d) => d.file), ["WeAreTheBorg_TRC", "OldAngels_C21", "BoltStarter_M10", "StarTrekBolts_SLD"]);
  assert.equal(all.total, 4);
  assert.deepEqual((await searchPrecons(ctx.db, "star trek commander")).decks, [
    { file: "WeAreTheBorg_TRC", name: "We Are the Borg", code: "TRC", set_name: "Star Trek Commander", type: "Commander Deck", released: "2026-11-13" }]);
  assert.deepEqual((await searchPrecons(ctx.db, "star trek")).decks.map((d) => d.code), ["TRC", "SLD"]);
  assert.deepEqual((await searchPrecons(ctx.db, "commander deck")).decks.map((d) => d.code), ["TRC", "C21"]);
  assert.deepEqual((await searchPrecons(ctx.db, "borg zzz")).decks, []);
  assert.equal((await searchPrecons(ctx.db, "", { limit: 1 })).decks.length, 1);
  assert.equal(web.calls.filter((u) => /DeckList/.test(u)).length, 1, "the index is fetched once");
});

test("a deck: boards with exact printings and finishes, decklist text, then the list import adds cards and the built deck", async () => {
  const p = await preconDeck(ctx.db, "WeAreTheBorg_TRC");
  assert.deepEqual([p.name, p.format, p.count, p.cards.length], ["We Are the Borg", "commander", 7, 4]);
  assert.deepEqual(p.cards[0], { name: "Atraxa, Praetors' Voice", quantity: 1, board: "commander", set: "2xm", collector_number: card(ID.atraxa).collector_number, finish: "foil" });
  const a = card(ID.atraxa), s = card(ID.sol);
  assert.match(p.text, new RegExp(`^Commander\\n1 Atraxa, Praetors' Voice \\(2XM\\) ${a.collector_number} \\*F\\*\\n\\nDeck\\n1 Sol Ring \\(C21\\) ${s.collector_number}\\n2 Lightning Bolt`));
  assert.doesNotMatch(p.text, /Drone/, "tokens are not cards of the deck");
  const out = addCardList(ctx.db, await resolveCardList(ctx.db, p.text), { binder: `Deck box: ${p.name}`, deck: { name: p.name, format: p.format } });
  assert.deepEqual([out.added_copies, out.cards, out.unresolved], [7, 4, []]);
  const foil = ctx.db.prepare("SELECT finish FROM collection WHERE scryfall_id = ?").get(ID.atraxa);
  assert.equal(foil.finish, "foil");
  const deck = ctx.db.prepare("SELECT status, format, box_binder FROM decks WHERE id = ?").get(out.deck_id);
  assert.deepEqual({ ...deck }, { status: "built", format: "commander", box_binder: "Deck box: We Are the Borg" });
  const calls = web.calls.length;
  await preconDeck(ctx.db, "WeAreTheBorg_TRC");
  assert.equal(web.calls.length, calls, "a deck's list is kept");
});

test("errors: bad file name 400, unknown deck 404, empty boards leave no section", async () => {
  await assert.rejects(() => preconDeck(ctx.db, "../x"), (e) => e.status === 400);
  await assert.rejects(() => preconDeck(ctx.db, "Nope_XXX"), (e) => e.status === 404);
  assert.equal(preconText([{ name: "Forest", quantity: 2, board: "main", set: null, collector_number: null, finish: "etched" }]), "Deck\n2 Forest *E*");
});
