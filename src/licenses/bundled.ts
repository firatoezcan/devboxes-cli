import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export type Work = {
  name: string;
  version: string;
  license?: string | null;
  texts: { path: string; text: string }[];
};

export const licenseFiles = (directory: string, { nested }: { nested: boolean }) =>
  readdirSync(directory, { recursive: nested, encoding: "utf8" })
    .filter(
      (path) =>
        !path.split("/").includes("node_modules") &&
        /licen[cs]e|copying|notice/i.test(basename(path)) &&
        !/\.(?:[cm]?[jt]sx?|map|json)$/i.test(path) &&
        statSync(join(directory, path)).isFile(),
    )
    .sort()
    .map((path) => ({ path, text: readFileSync(join(directory, path), "utf8").trim() }));

export const licenseSection = ({ name, version, license, texts }: Work) => {
  const identifier = license?.trim();
  const ownText = texts.some(({ path }) => !path.includes("/"));
  if (!ownText && !identifier)
    throw new Error(
      `${name} ${version} carries no license text and names no license. Add its license file to the package with a patch in patches/, or leave the package out.`,
    );
  return [
    `## ${name} - ${version}${identifier ? ` (${identifier})` : ""}\n`,
    ...(ownText ? [] : ["This package brings no license file of its own.\n"]),
    ...texts.map(({ path, text }) => `### ${path}\n\n${text}\n`),
  ].join("\n");
};

export const bundledLicenses = (modules: string[]) => {
  const files = modules.map((id) => resolve(id.replace(/\?.*$/, "")));
  const packageRoots = new Set(
    files.flatMap((file) => /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1] ?? []),
  );
  const packages = [...packageRoots].map((root) => {
    const {
      name,
      version = "0.0.0",
      license,
    }: { name: string; version?: string; license?: string } = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    );
    return licenseSection({ name, version, license, texts: licenseFiles(root, { nested: true }) });
  });
  const ownNotices = new Set(
    files
      .filter((file) => !file.includes("/node_modules/") && !file.includes("\0"))
      .map((file) => file.replace(/\.[^./]+$/, "") + ".LICENSE")
      .filter((file) => existsSync(file)),
  );
  return [
    "# Licenses\n\nThis program contains the works below, with the license files and notices that they bring. Where a work brings none, its entry says so.\n",
    ...[...new Set(packages)].sort(),
    ...[...ownNotices].sort().map((file) => `${readFileSync(file, "utf8").trim()}\n`),
  ].join("\n");
};
