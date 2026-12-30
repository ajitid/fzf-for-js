import "jest-expect-message";

import * as current from "../algo";
import * as reference from "./reference/algo";
import * as currentLib from "../main";
import { strToRunes } from "../runes";
import type { Slab } from "../slab";
import type { BaseOptions, FzfResultItem } from "../types";

// These tests check that algo.ts gives the same results as its frozen copy in reference/algo.ts.

const ALGO_NAMES = [
  "fuzzyMatchV1",
  "fuzzyMatchV2",
  "exactMatchNaive",
  "prefixMatch",
  "suffixMatch",
  "equalMatch",
] as const;

const BOOLS = [true, false];

// `reference/algo.ts` used in place of `algo.ts`. Modules loaded here are isolated, therefore this
// one and `currentLib` have a slab of their own.
let referenceLib!: typeof currentLib;
jest.isolateModules(() => {
  jest.doMock("../algo", () => reference);
  referenceLib = jest.requireActual("../main");
  jest.dontMock("../algo");
});

// from https://en.wikipedia.org/wiki/Linear_congruential_generator
function createRandom(seed: number) {
  return (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * max);
  };
}

type Random = ReturnType<typeof createRandom>;

const pick = <T>(random: Random, list: ArrayLike<T>) => list[random(list.length)];

// Alphabets are kept small so that patterns match often and score ties are common.
const ALPHABETS = {
  "ascii, few chars": "abAB ",
  "ascii, words": "aabcdeeinorstABCZ019 /-_.,\t",
  accents: "aeoöéÉàÀñçßİıaeo -",
  "greek and cyrillic": "αβσςΣΩάабвАБВйЙё .",
  "cjk and numbers": "漢字かなカナ한글٣Ⅷ½ a1、",
  "emoji and combining marks": "a😀é👍🏽ñb‍ ̈",
};

// Picks UTF-16 code units just like `strToRunes` does, so an emoji may get split into its halves.
function randomText(random: Random, alphabet: string, length: number) {
  let text = "";
  for (let i = 0; i < length; i++) text += pick(random, alphabet);
  return text;
}

// Picks chars from the text in order they appear, so in most of the cases the text would match it.
function randomPattern(random: Random, alphabet: string, text: string, length: number) {
  if (text.length === 0 || random(4) === 0) return randomText(random, alphabet, length);

  const contiguous = random(3) === 0;
  let pattern = "";
  let idx = random(3) === 0 ? 0 : random(text.length);
  while (pattern.length < length && idx < text.length) {
    pattern += text[idx];
    idx += contiguous ? 1 : 1 + random(4);
  }
  return pattern;
}

const createSlab = (size16: number, size32: number): Slab => ({
  i16: new Int16Array(size16),
  i32: new Int32Array(size32),
});

const toCodePoints = (str: string) => Array.from(str, (char) => char.codePointAt(0)!);

const bytes = ({ buffer }: Int16Array | Int32Array) => Buffer.from(buffer);

/**
 * Calls the current and the reference algo, each with its own slab, and checks that they give the
 * same result and leave the same values in the slab.
 */
function assertSame(
  name: (typeof ALGO_NAMES)[number],
  [caseSensitive, normalize, forward, withPos]: boolean[],
  text: string,
  pattern: string,
  slabs: [Slab, Slab] | [null, null],
  toRunes = strToRunes
) {
  const [actual, expected] = [current, reference].map((algo, i) => {
    const [result, pos] = algo[name](
      caseSensitive,
      normalize,
      forward,
      toRunes(text),
      toRunes(caseSensitive ? pattern : pattern.toLowerCase()),
      withPos,
      slabs[i]
    );
    return { result, pos: pos && [...pos] };
  });

  const msg = JSON.stringify({ name, caseSensitive, normalize, forward, withPos, text, pattern });
  expect(actual, msg).toEqual(expected);

  const [slab, referenceSlab] = slabs;
  if (slab !== null && referenceSlab !== null) {
    expect(bytes(slab.i16).equals(bytes(referenceSlab.i16)), `i16 slab, ${msg}`).toBe(true);
    expect(bytes(slab.i32).equals(bytes(referenceSlab.i32)), `i32 slab, ${msg}`).toBe(true);
  }

  return expected;
}

const FLAGS = BOOLS.flatMap((caseSensitive) =>
  BOOLS.flatMap((normalize) =>
    BOOLS.flatMap((forward) => BOOLS.map((withPos) => [caseSensitive, normalize, forward, withPos]))
  )
);

for (const [title, alphabet] of Object.entries(ALPHABETS)) {
  test(`algos are same as reference: ${title}`, () => {
    const random = createRandom(alphabet.length);
    // Smaller than the slab used by the library so that a text sometimes doesn't fit in it. They
    // are never cleared, hence every call finds what was left by the calls made before it.
    const slabs: [Slab, Slab] = [createSlab(600, 60), createSlab(600, 60)];

    let matches = 0;
    for (let i = 0; i < 60; i++) {
      const text = randomText(random, alphabet, random(i % 10 === 0 ? 200 : 40));
      const pattern = randomPattern(random, alphabet, text, random(9));

      for (const name of ALGO_NAMES) {
        const flags = pick(random, FLAGS);
        const { result } = assertSame(name, flags, text, pattern, slabs);
        assertSame(name, flags, text, pattern, [null, null]);
        if (result.start >= 0) matches++;
      }
    }
    expect(matches).toBeGreaterThan(60);
  });
}

test("algos are same as reference: empty, too long and barely (non-)ASCII inputs", () => {
  const slabs: [Slab, Slab] = [createSlab(600, 60), createSlab(600, 60)];
  const inputs = ["", " ", "a", "é", "  ab  ", "　ab\t", "BBA\u007f", "BBA\u0080"];

  for (const name of ALGO_NAMES) {
    for (const flags of FLAGS) {
      for (const text of inputs) {
        for (const pattern of ["", "a", "é", "\u0080", "ab", "ab ab ab ab"]) {
          assertSame(name, flags, text, pattern, slabs);
        }
      }
    }
  }
});

test("algos are same as reference: long texts", () => {
  const random = createRandom(7);
  const slabs: [Slab, Slab] = [createSlab(100 * 1024, 2048), createSlab(100 * 1024, 2048)];

  // fuzzyMatchV2 switches to v1 when text length * pattern length is more than the size of slab
  for (const length of [1300, 2048, 12000, 30000]) {
    for (const alphabet of [ALPHABETS["ascii, words"], ALPHABETS.accents]) {
      const text = randomText(random, alphabet, length);
      for (const patternLength of [1, 3, 8, 16]) {
        const pattern = randomPattern(random, alphabet, text, patternLength);
        for (const name of ALGO_NAMES) {
          assertSame(name, pick(random, FLAGS), text, pattern, slabs);
        }
      }
    }
  }
});

test("start which depends on values left in the slab is same as reference", () => {
  // The slab is never cleared, so while backtracing fuzzyMatchV2 can read cells of C that were
  // filled in an earlier call. Here it changes which one of the two dashes gets picked.
  const flags = [false, false, true, true];
  const slabs: [Slab, Slab] = [createSlab(600, 60), createSlab(600, 60)];

  const fresh = assertSame("fuzzyMatchV2", flags, "--BBA", "-a", slabs);
  expect(fresh.pos).toEqual([4, 0]);

  assertSame("fuzzyMatchV2", flags, "A Bc-b", "bb", slabs);
  const reused = assertSame("fuzzyMatchV2", flags, "--BBA", "-a", slabs);
  expect(reused.pos).toEqual([4, 1]);
});

test("algos are same as reference: code points above U+FFFF", () => {
  // `strToRunes` splits these in two, but the algos accept them as a single rune too
  const slabs: [Slab, Slab] = [createSlab(600, 60), createSlab(600, 60)];

  for (const name of ALGO_NAMES) {
    for (const flags of FLAGS) {
      assertSame(name, flags, "𠀀漢٣", "𠀀٣", slabs, toCodePoints);
      assertSame(name, flags, "𠀀漢٣", "𠀀٣", [null, null], toCodePoints);
    }
  }

  const flags = [false, false, true, true];
  const { pos } = assertSame("fuzzyMatchV2", flags, "𠀀漢٣", "𠀀٣", slabs, toCodePoints);
  expect(pos).toEqual([2, 0]);
});

const WORDS = [
  ..."calendar Calendar archive parser search-params fooBar BAZ_9 a/b.ts".split(" "),
  ..."café Zoë naïve ÉCOLE jalapeño İstanbul Straße ñandú".split(" "),
  ..."Привет мир йога Ωmega καλημέρα ΣΊΣΥΦΟΣ 漢字 かな カレンダー 한글 ٣٤ Ⅷ".split(" "),
  ..."😀 👍🏽 👩‍👩‍👧 n̈ q̃x | $5 !not ^up it's".split(" "),
];

function createItems(random: Random) {
  const items = ["", " ", "  calendar  ", "\tcafé", "foo bar", "foo\tbar", ...WORDS];
  for (let i = 0; i < 20; i++) {
    const length = i % 10 === 0 ? 300 : 1 + random(8);
    const words = Array.from({ length }, () => pick(random, WORDS));
    items.push(words.join(pick(random, [" ", " ", "-", "", ", "])));
  }
  return items;
}

// has every term type of extended match, on its own and combined
const QUERIES = [
  ..."calendar Cal café мир 漢 😀 'par ^foo bar$ ^かな$ !a !'cal !^foo !bar$ !^かな$".split(" "),
  "",
  "foo\\ bar",
  "cal arch",
  "calendar | 'archive !é",
  "^foo | мир$ а",
];

const toComparable = <U>(entries: FzfResultItem<U>[]) =>
  entries.map((entry) => ({ ...entry, positions: [...entry.positions] }));

type Options = Partial<Omit<BaseOptions<string>, "sort" | "tiebreakers">>;

const OPTIONS: Options[] = (["v2", "v1", false] as const).flatMap((fuzzy) =>
  (["smart-case", "case-sensitive", "case-insensitive"] as const).flatMap((casing) =>
    BOOLS.flatMap((normalize) => BOOLS.map((forward) => ({ fuzzy, casing, normalize, forward })))
  )
);

test("reference finders are using reference algos", () => {
  expect(new currentLib.Fzf([])["finder"].algoFn).toBe(current.fuzzyMatchV2);
  expect(new referenceLib.Fzf([])["finder"].algoFn).toBe(reference.fuzzyMatchV2);
});

for (const match of ["basicMatch", "extendedMatch"] as const) {
  test(`sync finder gives same results as reference: ${match}`, () => {
    const random = createRandom(11);
    const items = createItems(random);

    let matches = 0;
    for (const options of OPTIONS) {
      const [finder, referenceFinder] = [currentLib, referenceLib].map(
        (lib) => new lib.Fzf(items, { ...options, match: lib[match] })
      );
      for (const query of QUERIES) {
        const expected = toComparable(referenceFinder.find(query));
        const msg = JSON.stringify({ query, ...options });
        expect(toComparable(finder.find(query)), msg).toEqual(expected);
        if (query !== "") matches += expected.length;
      }
    }
    expect(matches).toBeGreaterThan(1000);
  });
}

for (const match of ["asyncBasicMatch", "asyncExtendedMatch"] as const) {
  test(`async finder gives same results as reference: ${match}`, async () => {
    const random = createRandom(13);
    // a step in async finder goes through 1000 items
    const items = Array.from({ length: 17 }, () => createItems(random)).flat();
    expect(items.length).toBeGreaterThan(1000);

    const [finder, referenceFinder] = [currentLib, referenceLib].map(
      (lib) => new lib.AsyncFzf(items, { match: lib[match] })
    );
    const expected = toComparable(await referenceFinder.find("cal"));
    expect(expected.length).toBeGreaterThan(100);
    expect(toComparable(await finder.find("cal"))).toEqual(expected);
  });
}

test("finder gives same results as reference: surrogate pairs and combining marks", () => {
  const [actual, expected] = [currentLib, referenceLib].map((lib) =>
    toComparable(new lib.Fzf(["😀e\u0301漢٣"]).find("😀漢"))
  );
  expect(actual).toEqual(expected);
  // Fzf composes "e\u0301" into a single char, and both halves of the emoji are matched
  expect(expected[0].positions).toEqual([3, 1, 0]);
});

test("sort, limit, tiebreakers and selector give same results as reference", () => {
  const random = createRandom(17);
  const items = createItems(random).map((text, id) => ({ id, text }));
  const selector = (v: (typeof items)[number]) => v.text;

  for (const query of QUERIES) {
    const [actual, expected] = [currentLib, referenceLib].map((lib) => {
      const tiebreakers = [lib.byLengthAsc, lib.byStartAsc];
      return [lib.basicMatch, lib.extendedMatch].flatMap((match) => [
        new lib.Fzf(items, { selector, match, tiebreakers }).find(query),
        new lib.Fzf(items, { selector, match, tiebreakers, limit: 5 }).find(query),
        new lib.Fzf(items, { selector, match, sort: false }).find(query),
        new lib.Fzf(items, { selector, match, sort: false, limit: 5 }).find(query),
      ]);
    });
    expect(actual.map(toComparable), query).toEqual(expected.map(toComparable));
  }
});
