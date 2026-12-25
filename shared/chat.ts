// A batch is one explicit start or resume, never an automatic extension.
export const CHAT = { turns: 6, recent: 6, chairAfter: 5, helpers: 2, chars: 200, output: 640 } as const;

export const DEBATE_CHARS = 800;
export const seatLimit = (count: number) => Math.ceil(CHAT.turns / count);
