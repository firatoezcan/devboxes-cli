export const normalizeDeviceCode = (typed: string) => typed.replace(/[\s-]/g, "").toUpperCase();

export const displayDeviceCode = (code: string) =>
  code.length > 4
    ? `${code.slice(0, Math.ceil(code.length / 2))}-${code.slice(Math.ceil(code.length / 2))}`
    : code;
