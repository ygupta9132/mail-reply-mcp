import { connect } from "node:net";
import { DOCKER_RUN, HOST, IMAP_PORT } from "./greenmail.js";

/** Fail fast, with the command to run, when the GreenMail container is not up. */
export default async function setup(): Promise<void> {
  const up = await new Promise<boolean>((resolve) => {
    const socket = connect(IMAP_PORT, HOST);
    socket.setTimeout(2000, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
  if (!up) {
    throw new Error(`GreenMail is not running on ${HOST}:${IMAP_PORT}. Start it with:\n${DOCKER_RUN}`);
  }
}
