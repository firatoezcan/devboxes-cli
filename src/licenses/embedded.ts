export const embeddedLicenses = async () => {
  const file = Bun.embeddedFiles.find((embedded) =>
    (embedded as File).name.startsWith("third-party-"),
  );
  if (!file)
    throw new Error("Only a built program holds its licenses, and this one runs from its source.");
  return file.text();
};
