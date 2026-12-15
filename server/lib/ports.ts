// The dashboard's two ports, read once: the page's, and one up where artifacts are served (server.ts opens both).
// The skill installer writes the second onto every machine (skill-install.ts), so an agent's links point here.
export const PORT = process.env.PORT || 7777;
/** Where artifacts are served — see the second listener at the end of server.ts. */
export const ARTIFACTS_PORT = Number(PORT) + 1;
