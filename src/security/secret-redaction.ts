import Type from "typebox";
import Value from "typebox/value";

import type { JsonValue } from "../protocol/json";

export const redactedSecret = "[redacted]";

const eitherCase = (hex: string) =>
  hex.replace(/[a-f]/gi, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`);

const textPattern = (secret: string) =>
  Array.from(new Intl.Segmenter().segment(secret), ({ segment }) => {
    const forms = new Set([
      RegExp.escape(segment),
      RegExp.escape(JSON.stringify(segment).slice(1, -1)),
      ...(/^[\w.-]$/.test(segment)
        ? []
        : [eitherCase(Buffer.from(segment).toString("hex").replace(/../g, "%$&"))]),
      ...(segment === " " ? ["\\+"] : []),
    ]);
    return forms.size > 1 ? `(?:${[...forms].join("|")})` : RegExp.escape(segment);
  }).join("");

const encodedPatterns = (secret: string) => {
  if (secret.length < 8) return [];
  const bytes = Buffer.from(secret);
  const base64 = [0, 1, 2].flatMap((offset) => {
    const core = Buffer.concat([Buffer.alloc(offset), bytes])
      .toString("base64")
      .slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
    return [core, core.replaceAll("+", "-").replaceAll("/", "_")];
  });
  return [
    ...base64.map((encoded) => encoded.split("").map((character) => RegExp.escape(character))),
    bytes.toString("hex").split("").map(eitherCase),
  ].map((characters) => characters.join("\\s*"));
};

const secretsPattern = (secretValues: readonly string[]) =>
  new RegExp(
    [...new Set(secretValues)]
      .filter((secret) => secret !== "")
      .sort((left, right) => right.length - left.length)
      .flatMap((secret) => [...encodedPatterns(secret), textPattern(secret)])
      .join("|") || "(?!)",
    "g",
  );

export const redactSecretText = (
  value: string,
  secretValues: readonly string[],
  tokenPatterns: readonly { pattern: RegExp }[] = [],
) =>
  redactPatternMatches(value.replace(secretsPattern(secretValues), redactedSecret), tokenPatterns);

export const secretRedactingReviver = (
  secretValues: readonly string[],
  tokenPatterns: readonly { pattern: RegExp }[] = [],
) => {
  const pattern = secretsPattern(secretValues);
  return (_key: string, value: JsonValue) =>
    Value.Check(Type.String(), value)
      ? redactPatternMatches(value.replace(pattern, redactedSecret), tokenPatterns)
      : value;
};

export const redactPatternMatches = (value: string, patterns: readonly { pattern: RegExp }[]) =>
  patterns.reduce(
    (text, { pattern }) =>
      text.replace(
        new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`),
        redactedSecret,
      ),
    value,
  );
