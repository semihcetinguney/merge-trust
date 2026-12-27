import { expect, test } from "vitest";
import { serialize } from "../src/serialize";

test("the content of an object key counts", () => {
  const first = serialize(new Map([[{ id: 1 }, "x"]]));
  const second = serialize(new Map([[{ id: 2 }, "x"]]));

  expect(first).not.toBe(second);
});
