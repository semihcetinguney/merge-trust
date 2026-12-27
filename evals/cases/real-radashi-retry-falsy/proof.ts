import { expect, test } from "vitest";
import * as _ from "radashi";

test("falsy values are handled like any other", async () => {
  let exits = 0;
  await _.retry({ times: 3 }, async (exit) => {
    exits++;
    exit(undefined);
  }).catch(() => {});

  let throws = 0;
  await _.retry({ times: 3 }, async () => {
    throws++;
    throw 0;
  }).catch(() => {});

  expect([exits, throws]).toEqual([1, 3]);
});
