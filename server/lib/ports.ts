// The dashboard's port, read once. The skill installer writes it onto every machine (skill-install.ts), so an agent's links point here.
export const PORT = process.env.PORT || 7777;
/** Where artifacts were served: sent on to PORT (the end of server.ts). */
export const OLD_ARTIFACTS_PORT = Number(PORT) + 1;
