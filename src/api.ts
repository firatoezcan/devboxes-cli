import { devboxesUserAgent } from "@devboxes/protocol/runner-callbacks";

import packageJson from "../package.json";

export const cliVersion: string = packageJson.version;
export const cliUserAgent = devboxesUserAgent(cliVersion, process.platform, process.arch);

declare global {
  var DEVBOXES_DEFAULT_API_ORIGIN: string | undefined;
}
export const defaultApiOrigin = globalThis.DEVBOXES_DEFAULT_API_ORIGIN;
