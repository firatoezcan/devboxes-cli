import Type from "typebox";
import Value from "typebox/value";

import {
  type KnownMatch,
  leftmostFirstMatches,
  type Span,
  unfinishedStart,
  type Writing,
} from "./form-automaton";
import type { JsonValue } from "../protocol/json";

export const redactedSecret = "[redacted]";

const htmlForms = new Map([
  ["&", ["&amp;"]],
  ["<", ["&lt;"]],
  [">", ["&gt;"]],
  ['"', ["&quot;", "&#34;"]],
  ["'", ["&#39;", "&#x27;", "&apos;"]],
]);

const segmentForms = (secret: string): Writing =>
  Array.from(new Intl.Segmenter().segment(secret), ({ segment }) => [
    ...[
      ...new Set([
        segment,
        JSON.stringify(segment).slice(1, -1),
        ...(segment === " " ? ["+"] : []),
        ...(htmlForms.get(segment) ?? []),
      ]),
    ].map((form) => ({ form, caseless: false })),
    ...(/^[\w.-]$/.test(segment)
      ? []
      : [{ form: Buffer.from(segment).toString("hex").replace(/../g, "%$&"), caseless: true }]),
  ]);

const base64Forms = (secret: string) => {
  if (secret.length < 8) return [];
  const bytes = Buffer.from(secret);
  return [
    ...new Set(
      [0, 1, 2].flatMap((offset) => {
        const core = Buffer.concat([Buffer.alloc(offset), bytes])
          .toString("base64")
          .slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
        return [core, core.replaceAll("+", "-").replaceAll("/", "_")];
      }),
    ),
  ];
};

const hexForms = (secret: string) =>
  secret.length < 8 ? [] : [Buffer.from(secret).toString("hex")];

type Finder = (text: string) => Span[];

type Alternative =
  | { written: string; spaced: boolean; caseless: boolean }
  | { writing: Writing; plain: string };

const watchedAlternatives = (secretValues: readonly string[]): Alternative[] =>
  [...new Set(secretValues)]
    .filter((secret) => secret !== "")
    .sort((left, right) => right.length - left.length)
    .flatMap((secret): Alternative[] => {
      const writing = segmentForms(secret);
      return [
        ...base64Forms(secret).map((written) => ({ written, spaced: true, caseless: false })),
        ...hexForms(secret).map((written) => ({ written, spaced: true, caseless: true })),
        writing.every((forms) => forms.length === 1)
          ? { written: secret, spaced: false, caseless: false }
          : { writing, plain: secret },
      ];
    });

const knownMatches = (text: string, alternatives: readonly Alternative[]) => {
  const found: KnownMatch[] = [];
  const exact = alternatives.some((alternative) => "written" in alternative && alternative.spaced)
    ? text.replace(/\s+/g, "")
    : "";
  const caseless = exact.replace(/[A-F]/g, (letter) => letter.toLowerCase());
  let runs: RegExpExecArray[] = [];
  const runStarts: number[] = [];
  const positionOf = (index: number) => {
    if (runs.length === 0) {
      runs = [...text.matchAll(/\S+/g)];
      let length = 0;
      for (const run of runs) {
        runStarts.push(length);
        length += run[0].length;
      }
    }
    let low = 0;
    let high = runStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((runStarts[middle] ?? 0) <= index) low = middle;
      else high = middle - 1;
    }
    return (runs[low]?.index ?? 0) + index - (runStarts[low] ?? 0);
  };
  alternatives.forEach((alternative, rank) => {
    if ("plain" in alternative) {
      for (
        let index = text.indexOf(alternative.plain);
        index >= 0;
        index = text.indexOf(alternative.plain, index + 1)
      )
        found.push([index, rank, index + alternative.plain.length]);
      return;
    }
    const { written, spaced } = alternative;
    const searched = !spaced ? text : alternative.caseless ? caseless : exact;
    for (
      let index = searched.indexOf(written);
      index >= 0;
      index = searched.indexOf(written, index + 1)
    )
      found.push(
        spaced
          ? [positionOf(index), rank, positionOf(index + written.length - 1) + 1]
          : [index, rank, index + written.length],
      );
  });
  return found;
};

const watchedFinder = (secretValues: readonly string[]): Finder => {
  const alternatives = watchedAlternatives(secretValues);
  const matches = leftmostFirstMatches(
    alternatives.map((alternative) => ("writing" in alternative ? alternative.writing : null)),
  );
  return (text) => matches(text, knownMatches(text, alternatives));
};

const everywhere = (tokenPatterns: readonly { pattern: RegExp }[]): Finder[] =>
  tokenPatterns.map(({ pattern }) => {
    const global = new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`);
    return (text) =>
      [...text.matchAll(global)].map((match): Span => [match.index, match.index + match[0].length]);
  });

const replacedSpans = (
  value: string,
  spans: readonly Span[],
  replacement: (span: Span) => string,
) => {
  const pieces: string[] = [];
  let at = 0;
  for (const span of spans) {
    pieces.push(value.slice(at, span[0]), replacement(span));
    at = span[1];
  }
  pieces.push(value.slice(at));
  return pieces.join("");
};

export const sortedDisjointSpans = (spans: readonly Span[]) =>
  [...spans]
    .sort(([left], [right]) => left - right)
    .reduce<Span[]>((joined, [from, to]) => {
      const last = joined[joined.length - 1];
      if (last && from < last[1]) joined[joined.length - 1] = [last[0], Math.max(last[1], to)];
      else joined.push([from, to]);
      return joined;
    }, []);

const redactionSpans = (value: string, finders: readonly Finder[]) =>
  finders.reduce<{ masked: string; spans: Span[] }>(
    ({ masked, spans }, finder) => {
      const found = finder(masked);
      return {
        masked: replacedSpans(masked, found, ([from, to]) => "]".repeat(to - from)),
        spans: [...spans, ...found],
      };
    },
    { masked: value, spans: [] },
  ).spans;

const redactSpans = (value: string, finders: readonly Finder[]) =>
  replacedSpans(value, sortedDisjointSpans(redactionSpans(value, finders)), () => redactedSecret);

export const watchedSpans = (value: string, secretValues: readonly string[]) =>
  watchedFinder(secretValues)(value);

export const redactSecretText = (
  value: string,
  secretValues: readonly string[],
  tokenPatterns: readonly { pattern: RegExp }[] = [],
) => redactSpans(value, [watchedFinder(secretValues), ...everywhere(tokenPatterns)]);

export const redactedSettledText = (
  value: string,
  secretValues: readonly string[],
  tokenPatterns: readonly { pattern: RegExp }[],
) => {
  const watched = [...new Set(secretValues)].filter((secret) => secret !== "");
  const finders = [watchedFinder(watched), ...everywhere(tokenPatterns)];
  const matched = redactionSpans(value, finders);
  const outsideMatches = (start: number): number => {
    const around = matched.find(([from, to]) => from < start && start < to);
    return around ? outsideMatches(around[1]) : start;
  };
  const written = [...value.matchAll(/\S/g)];
  const lowered = written.map(([character]) => character.toLowerCase());
  const startOfUnfinishedEncoding = (form: string) => {
    const characters = form.toLowerCase();
    for (let at = Math.max(0, lowered.length - characters.length + 1); at < lowered.length; at++) {
      let index = 0;
      while (at + index < lowered.length && lowered[at + index] === characters[index]) index += 1;
      if (at + index === lowered.length) return written[at]?.index ?? value.length;
    }
    return value.length;
  };
  let lastWord = value.length;
  while (lastWord > 0 && /\S/.test(value[lastWord - 1] ?? "")) lastWord -= 1;
  const starts = [
    lastWord,
    value.indexOf("-----BEGIN", value.lastIndexOf("\n") + 1),
    ...watched.map((secret) => unfinishedStart(value, segmentForms(secret))),
    ...watched
      .flatMap((secret) => [...base64Forms(secret), ...hexForms(secret)])
      .map(startOfUnfinishedEncoding),
  ].filter((start) => start >= 0);
  return redactSpans(value.slice(0, Math.min(...starts.map(outsideMatches))), finders);
};

export const secretRedactingReviver = (
  secretValues: readonly string[],
  tokenPatterns: readonly { pattern: RegExp }[] = [],
) => {
  const finders = [watchedFinder(secretValues), ...everywhere(tokenPatterns)];
  return (_key: string, value: JsonValue) =>
    Value.Check(Type.String(), value) ? redactSpans(value, finders) : value;
};

export const redactPatternMatches = (value: string, patterns: readonly { pattern: RegExp }[]) =>
  redactSpans(value, everywhere(patterns));
