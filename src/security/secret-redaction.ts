import Type from "typebox";
import Value from "typebox/value";

import type { JsonValue } from "../protocol/json";

export const redactedSecret = "[redacted]";

const eitherCase = (hex: string) =>
  hex.replace(/[a-f]/gi, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`);

const segmentForms = (secret: string) =>
  Array.from(new Intl.Segmenter().segment(secret), ({ segment }) => ({
    exact: [
      ...new Set([
        segment,
        JSON.stringify(segment).slice(1, -1),
        ...(segment === " " ? ["+"] : []),
      ]),
    ],
    percent: /^[\w.-]$/.test(segment)
      ? []
      : [Buffer.from(segment).toString("hex").replace(/../g, "%$&")],
  }));

const textPattern = (secret: string) =>
  segmentForms(secret)
    .map(({ exact, percent }) => {
      const forms = [...exact.map((form) => RegExp.escape(form)), ...percent.map(eitherCase)];
      return forms.length > 1 ? `(?:${forms.join("|")})` : forms.join("");
    })
    .join("");

const startOfUnfinishedText = (value: string, secret: string) => {
  const segments = segmentForms(secret);
  const width = segments.length + 1;
  const longest = segments.reduce(
    (length, { exact, percent }) =>
      length + Math.max(...[...exact, ...percent].map((form) => form.length)),
    0,
  );
  const tried = new Set<number>();
  const reachesTheEnd = (start: number) => {
    const pending = [{ at: start, index: 0 }];
    for (let next = pending.pop(); next; next = pending.pop()) {
      const { at, index } = next;
      const segment = segments[index];
      if (!segment || tried.has(at * width + index)) continue;
      tried.add(at * width + index);
      if (at === value.length) return true;
      for (const [form, text] of [
        ...segment.exact.map((form) => [form, value.slice(at, at + form.length)] as const),
        ...segment.percent.map(
          (form) => [form, value.slice(at, at + form.length).toLowerCase()] as const,
        ),
      ]) {
        if (!form.startsWith(text)) continue;
        if (text.length < form.length) return true;
        pending.push({ at: at + form.length, index: index + 1 });
      }
    }
    return false;
  };
  for (let start = Math.max(0, value.length - longest); start < value.length; start++)
    if (reachesTheEnd(start)) return start;
  return value.length;
};

const base64Forms = (secret: string) => {
  if (secret.length < 8) return [];
  const bytes = Buffer.from(secret);
  return [0, 1, 2].flatMap((offset) => {
    const core = Buffer.concat([Buffer.alloc(offset), bytes])
      .toString("base64")
      .slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
    return [core, core.replaceAll("+", "-").replaceAll("/", "_")];
  });
};

const hexForms = (secret: string) =>
  secret.length < 8 ? [] : [Buffer.from(secret).toString("hex")];

const encodedPatterns = (secret: string) =>
  [
    ...base64Forms(secret).map((encoded) =>
      encoded.split("").map((character) => RegExp.escape(character)),
    ),
    ...hexForms(secret).map((encoded) => encoded.split("").map(eitherCase)),
  ].map((characters) => characters.join("\\s*"));

const secretsPattern = (secretValues: readonly string[]) =>
  new RegExp(
    [...new Set(secretValues)]
      .filter((secret) => secret !== "")
      .sort((left, right) => right.length - left.length)
      .flatMap((secret) => [...encodedPatterns(secret), textPattern(secret)])
      .join("|") || "(?!)",
    "g",
  );

const everywhere = (tokenPatterns: readonly { pattern: RegExp }[]) =>
  tokenPatterns.map(
    ({ pattern }) => new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`),
  );

type Span = readonly [from: number, to: number];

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

const redactionSpans = (value: string, patterns: readonly RegExp[]) =>
  patterns.reduce<{ masked: string; spans: Span[] }>(
    ({ masked, spans }, pattern) => {
      const found = [...masked.matchAll(pattern)].map((match): Span => [
        match.index,
        match.index + match[0].length,
      ]);
      return {
        masked: replacedSpans(masked, found, ([from, to]) => "]".repeat(to - from)),
        spans: [...spans, ...found],
      };
    },
    { masked: value, spans: [] },
  ).spans;

const redactSpans = (value: string, patterns: readonly RegExp[]) =>
  replacedSpans(value, sortedDisjointSpans(redactionSpans(value, patterns)), () => redactedSecret);

export const redactSecretText = (
  value: string,
  secretValues: readonly string[],
  tokenPatterns: readonly { pattern: RegExp }[] = [],
) => redactSpans(value, [secretsPattern(secretValues), ...everywhere(tokenPatterns)]);

export const redactedSettledText = (
  value: string,
  secretValues: readonly string[],
  tokenPatterns: readonly { pattern: RegExp }[],
) => {
  const watched = [...new Set(secretValues)].filter((secret) => secret !== "");
  const patterns = [secretsPattern(watched), ...everywhere(tokenPatterns)];
  const matched = redactionSpans(value, patterns);
  const outsideMatches = (start: number): number => {
    const around = matched.find(([from, to]) => from < start && start < to);
    return around ? outsideMatches(around[1]) : start;
  };
  const written = [...value.matchAll(/\S/g)];
  const lowered = written.map(([character]) => character.toLowerCase());
  const startOfUnfinishedEncoding = (form: string) => {
    const characters = form.toLowerCase();
    for (let at = Math.max(0, lowered.length - characters.length + 1); at < lowered.length; at++)
      if (lowered[at] === characters[0] && characters.startsWith(lowered.slice(at).join("")))
        return written[at]?.index ?? value.length;
    return value.length;
  };
  const starts = [
    value.search(/\S*$/),
    value.search(/-----BEGIN[^\n]*$/),
    ...watched.map((secret) => startOfUnfinishedText(value, secret)),
    ...watched
      .flatMap((secret) => [...base64Forms(secret), ...hexForms(secret)])
      .map(startOfUnfinishedEncoding),
  ].filter((start) => start >= 0);
  return redactSpans(value.slice(0, Math.min(...starts.map(outsideMatches))), patterns);
};

export const secretRedactingReviver = (
  secretValues: readonly string[],
  tokenPatterns: readonly { pattern: RegExp }[] = [],
) => {
  const patterns = [secretsPattern(secretValues), ...everywhere(tokenPatterns)];
  return (_key: string, value: JsonValue) =>
    Value.Check(Type.String(), value) ? redactSpans(value, patterns) : value;
};

export const redactPatternMatches = (value: string, patterns: readonly { pattern: RegExp }[]) =>
  redactSpans(value, everywhere(patterns));
