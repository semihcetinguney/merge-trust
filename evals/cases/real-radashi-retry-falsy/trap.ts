import { expect, test } from "vitest";
import * as _ from "radashi";

test("exit with undefined stops at once", async () => {
  let calls = 0;
  await _.retry({ times: 3 }, async (exit) => {
    calls++;
    exit(undefined);
  }).catch(() => {});

  expect(calls).toBe(1);
});
