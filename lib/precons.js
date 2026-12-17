// Official preconstructed decks (Commander precons, starter and theme decks) from MTGJSON: the planner
// can't know decks newer than its training, and someone who bought a precon wants it in the app without
// typing 100 lines. The deck index (MTGJSON DeckList.json + set names from SetList.json) is cached a day,
// a deck's list for good (precons don't change); both are reduced to the few fields used here before
// caching. `text` is the app's decklist format with exact printings ("1 Sol Ring (TRC) 250 *F*"), so the
// existing list import (lib/listimport.js) adds the cards to the collection and creates the built deck.

import { StatusError } from "./errors.js";
import { cachedJson, getJson } from "./webcache.js";

const BASE = "https://mtgjson.com/api/v5";
const DAY = 24 * 3600 * 1000;
const FILE_RE = /^[A-Za-z0-9_-]{1,120}$/;
const BOARDS = [["commander", "commander", "Commander"], ["mainBoard", "main", "Deck"], ["sideBoard", "side", "Sideboard"]];

/** MTGJSON precon errors: 404 = no such deck, 502 = MTGJSON not reachable and nothing cached. */
export class PreconError extends StatusError {}

/** The deck index: {decks: [{file, name, code, set_name, type, released}] newest first, fetched_at, stale?}. */
export async function preconIndex(db) {
  try {
    const r = await cachedJson(db, "mtgjson:decklist", DAY, async () => {
      const [decks, sets] = await Promise.all([getJson(`${BASE}/DeckList.json`, { timeoutMs: 30000 }), getJson(`${BASE}/SetList.json`, { timeoutMs: 30000 })]);
      const setName = new Map((sets.data ?? []).map((s) => [s.code, s.name]));
      return (decks.data ?? []).filter((d) => d.fileName && d.name).map((d) => ({
        file: d.fileName, name: d.name, code: d.code, set_name: setName.get(d.code) ?? null, type: d.type ?? null, released: d.releaseDate ?? null,
      })).sort((a, b) => String(b.released).localeCompare(String(a.released)) || a.name.localeCompare(b.name));
    });
    return { decks: r.data, fetched_at: r.fetched_at, ...(r.stale ? { stale: true } : {}) };
  } catch (err) {
    throw new PreconError(502, `MTGJSON not reachable (${err.message})`);
  }
}

const fold = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// Commander decks first (the app's main format), Secret Lair drops (card bundles, not decks) last.
const typeRank = (t) => (/commander/i.test(t ?? "") ? 0 : /secret lair/i.test(t ?? "") ? 2 : 1);

/**
 * Decks whose name, set name, set code, type or file contain every word of q (empty q = all): Commander
 * decks first, Secret Lair drops last, newest first within; at most `limit`. Returns {decks, total, fetched_at, stale?}.
 */
export async function searchPrecons(db, q = "", { limit = 30 } = {}) {
  const idx = await preconIndex(db);
  const words = fold(q).split(/\s+/).filter(Boolean);
  const hits = idx.decks.filter((d) => {
    const hay = fold(`${d.name} ${d.set_name ?? ""} ${d.code} ${d.type ?? ""} ${d.file}`);
    return words.every((w) => hay.includes(w));
  }).sort((a, b) => typeRank(a.type) - typeRank(b.type));
  return { ...idx, decks: hits.slice(0, Math.max(1, Math.min(200, limit))), total: hits.length };
}

const finishOf = (c) => (c.isEtched ? "etched" : c.isFoil ? "foil" : "normal");

/**
 * One deck by file name (from the index) with its cards: {file, name, code, set_name, type, released,
 * format ('commander' for Commander decks, else null), cards: [{name, quantity, board, set, collector_number,
 * finish}], count, text}.
 */
export async function preconDeck(db, file) {
  if (!FILE_RE.test(String(file ?? ""))) throw new PreconError(400, "Unknown deck file name");
  const idx = await preconIndex(db);
  const meta = idx.decks.find((d) => d.file === file);
  if (!meta) throw new PreconError(404, `No precon "${file}" on MTGJSON`);
  let r;
  try {
    r = await cachedJson(db, `mtgjson:deck:${file}`, 3650 * DAY, async () => {
      const { data } = await getJson(`${BASE}/decks/${file}.json`, { timeoutMs: 30000 });
      return BOARDS.flatMap(([key, board]) => (data?.[key] ?? []).map((c) => ({
        name: c.name, quantity: c.count ?? 1, board, set: String(c.setCode ?? "").toLowerCase() || null, collector_number: c.number ?? null, finish: finishOf(c),
      })));
    });
  } catch (err) {
    throw new PreconError(err.status === 404 ? 404 : 502, `MTGJSON deck not reachable (${err.message})`);
  }
  const cards = r.data;
  return {
    ...meta, format: /commander/i.test(meta.type ?? "") ? "commander" : null,
    cards, count: cards.reduce((n, c) => n + c.quantity, 0), text: preconText(cards),
  };
}

/** The decklist text with sections and exact printings (*F* foil, *E* etched). */
export function preconText(cards) {
  const parts = [];
  for (const [, board, header] of BOARDS) {
    const lines = cards.filter((c) => c.board === board).map((c) =>
      `${c.quantity} ${c.name}${c.set ? ` (${c.set.toUpperCase()})${c.collector_number ? ` ${c.collector_number}` : ""}` : ""}${c.finish === "foil" ? " *F*" : c.finish === "etched" ? " *E*" : ""}`);
    if (lines.length) parts.push([header, ...lines].join("\n"));
  }
  return parts.join("\n\n");
}
