export const namedZone = (timezone: string | null) => {
  const city = /^(?!Etc\/).*\/(.+)$/.exec(timezone ?? "")?.[1]?.replaceAll("_", " ");
  return city && timezone
    ? { timeZone: timezone, name: `${city} time` }
    : { timeZone: "UTC", name: "UTC" };
};

export const dayAndNamedTime = (date: Date, timezone: string | null) => {
  const { timeZone, name } = namedZone(timezone);
  return `${date.toLocaleDateString("en-US", { timeZone, dateStyle: "long" })} at ${date.toLocaleTimeString("en-GB", { timeZone, timeStyle: "short" })} ${name}`;
};
