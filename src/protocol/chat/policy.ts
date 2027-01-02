export const chatModelCandidates = { maxItems: 20 } as const;

export const minimumContextTokens = { chat: 128_000, coding: 200_000 } as const;

export const minimumContextWords = (use: keyof typeof minimumContextTokens) =>
  `${use === "chat" ? "Chat" : "Work"} needs a model with at least ${minimumContextTokens[use].toLocaleString("en-US")} tokens of context`;
