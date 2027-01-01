import { open } from "nsh/test";

const OPEN = { width: 900, height: 4000, platform: "linux" } as const;

/** The fixture on one page, in one scenario. */
export async function start(scenario: string, page: string | null) {
  const app = await open("host.fixture.tsx", OPEN);
  await app.press(`text:scenario ${scenario}`);
  if (page) await app.press(`text:page ${page}`);
  const log = () => app.texts("label:log").join("\n");
  const logged = (text: string) => app.waitUntil(() => log().includes(text));
  return { app, log, logged };
}
