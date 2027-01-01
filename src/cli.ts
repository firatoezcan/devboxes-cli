#!/usr/bin/env bun

import { embeddedLicenses } from "@devboxes/licenses/embedded";
import { Command } from "commander";

import { cliVersion, defaultApiOrigin } from "./api";
import { addAuthenticationCommands } from "./auth";
import { CommandError, writeOutput } from "./commands";
import type { LogIn } from "./connection";
import { addAccountCommands } from "./devboxes";
import { addRunnerCommands } from "./runner/runner";

const logInAgain: LogIn = async ({ config, api }) => {
  process.stderr.write("This change needs a recent sign-in. Sign in again to continue.\n");
  await createDevboxesCommand().parseAsync(
    [
      ...Bun.argv.slice(0, 2),
      ...(config === undefined ? [] : ["--config", config]),
      ...(api === undefined ? [] : ["--api", api]),
      "login",
    ],
    { from: "node" },
  );
};

export const createDevboxesCommand = () => {
  const program = new Command()
    .name("devboxes")
    .description(
      "The devboxes command-line tool. Use it to sign in, to find devboxes' commands and run them from a terminal, and to run a computer as a Runner.",
    )
    .version(cliVersion, "-V, --version", "Print the version number and exit.")
    .configureOutput({
      writeErr: (text) => {
        if (!program.opts<{ json?: boolean }>().json) process.stderr.write(text);
      },
    })
    .exitOverride((error) => {
      if (error.exitCode !== 0 && program.opts<{ json?: boolean }>().json) {
        throw new CommandError("INVALID_USAGE", error.message.replace(/^error: /, ""));
      }
    })
    .option(
      "--config <path>",
      "Use a different saved account file. The file holds the API origin and your sign-in credential, but no default Organization. By default it's devboxes/config.json in your platform's config folder: $XDG_CONFIG_HOME when that's set, ~/Library/Application Support on macOS, %APPDATA% on Windows, and ~/.config everywhere else.",
    )
    .option(
      "--api <url>",
      defaultApiOrigin
        ? "The API origin to talk to. It takes precedence over DEVBOXES_API_URL, which takes precedence over the saved account's origin, which in turn takes precedence over this release's default origin. A saved credential belongs to a single origin, so pointing the same file at another origin is refused with API_ORIGIN_MISMATCH; use a separate --config file for each origin."
        : "API origin, also read from DEVBOXES_API_URL; required without a saved account",
    )
    .option("--json", "Write results and errors as machine-readable JSON.");

  addRunnerCommands(program, logInAgain);
  addAccountCommands(program, logInAgain);
  addAuthenticationCommands(program);
  program
    .command("licenses")
    .description("Print the licenses of the software that this program contains.")
    .action(async () => {
      const licenses = await embeddedLicenses();
      await writeOutput(
        program.opts<{ json?: boolean }>().json ? `${JSON.stringify({ licenses })}\n` : licenses,
      );
    });
  return program;
};

if (import.meta.main) {
  const forceColor = process.env.FORCE_COLOR;
  for (const stream of [process.stdout, process.stderr]) {
    if (stream.isTTY || (forceColor && forceColor !== "0" && forceColor !== "false")) continue;
    const write = stream.write.bind(stream);
    stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) =>
      write(
        chunk instanceof Uint8Array ? chunk : Bun.stripANSI(chunk),
        ...(rest as []),
      )) as typeof stream.write;
  }

  const program = createDevboxesCommand();
  try {
    const { operands, unknown } = program.parseOptions(Bun.argv.slice(2));
    const bare = operands.length === 0 && unknown.length === 0;
    await program.parseAsync(bare ? [...Bun.argv, "--help"] : Bun.argv, { from: "node" });
  } catch (error) {
    const failure = CommandError.from(error);
    console.error(
      program.opts<{ json?: boolean }>().json ? JSON.stringify(failure.toJSON()) : String(failure),
    );
    process.exit(1);
  }
}
