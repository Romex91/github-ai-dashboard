// The dashboard's port, read once. The skill installer writes it onto every machine (skill-install.ts), so an agent's links point here.
export const PORT = process.env.PORT || 7777;
// Not for what the dashboard starts: a tmux server passes it on, and a project's own server run in a terminal took this port.
delete process.env.PORT;
/** Where artifacts were served: sent on to PORT (the end of server.ts). */
export const OLD_ARTIFACTS_PORT = Number(PORT) + 1;
